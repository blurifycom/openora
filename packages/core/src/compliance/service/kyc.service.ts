import { randomUUID } from 'node:crypto';
import {
  DrizzleService,
  createDomainError,
  createLogger,
  findOneOrThrow,
  makeConflictError,
  makeNotFoundError,
  mapConcurrent,
  reportError,
  serializeRow,
  sumInPivot,
  type EventBus,
} from '@openora/core/server';
import {
  isAdultDateOfBirth,
  normalizeKycStatus,
  resolveMinPlayerAge,
  type KycAdapter,
  type AuditWritePort,
  type ExchangeRateReader,
  type KycCheckResult,
  type KycDocument,
  type KycRiskSignals,
  type KycStatusWriter,
  type KycStatusTransition,
  type KycTier,
  KYC_TIERS,
  type KycVendorStatus,
  type KycStatus,
  type PlatformConfig,
  type IdentityReader,
  type Player,
  type User,
  type WalletReader,
  ClientMeta,
  resolveExchangeRatePivot,
} from '@openora/core/contracts';
import { and, desc, eq, sql } from 'drizzle-orm';
import * as z from 'zod';
import { kycVerification, type KycVerification } from '../schema/index.js';
import { player } from '@openora/core/pam/schema/profile';
import type {
  SubmitKycInput,
  PlayerKycView,
  PlayerKycSummaryView,
  KycVerificationSummary,
  KycOverrideStatus,
  BulkApproveKycResult,
} from '../contract/index.js';
import {
  closeSupersededKycSubmission,
  endKycSubmissionClaim,
  insertKycSubmission,
  isHeldUnderage,
  isStandingKycVerification,
  isSupersededKycSubmission,
  refuseLiveKycSubmission,
  supersedesKycSubmission,
  UNDERAGE_REASON,
  takeKycSubmissionClaim,
  withKycReferenceLock,
  withKycSubmitLock,
  KYC_IN_PROGRESS_STATUSES,
  type KycDb,
  type KycSubmission,
  type RecordedKycSubmission,
} from './kyc-submission-claim.service.js';
import { KycVerificationInProgressError } from './shared/shared.errors.js';
import { CumulativeDepositReKycTrigger, type ReKycTrigger } from './re-kyc-trigger.js';

const logger = createLogger('compliance-kyc');

type KycVendorDecisionDetails = {
  reason?: string;
  documentTypes?: KycDocument['type'][];
  riskSignals?: KycRiskSignals;
  checks?: KycCheckResult[];
  receivedAt?: Date;
};

type KycReconcileDecision = KycVendorDecisionDetails & {
  vendorStatus: KycVendorStatus;
  dob: VendorDateOfBirth;
};

type KycReconcileOutcome = { row: KycVerification; changed: boolean; repeatsApproval: boolean };

const DEFAULT_PROVIDER = 'mock';
const MANUAL_PROVIDER = 'manual';
const BULK_APPROVE_CONCURRENCY = 10;

export const PlayerNotFoundError = makeNotFoundError('Player');

const KycVerificationNotFoundError = makeNotFoundError('KycVerification');

export const KycResubmissionAlreadyRequestedError = makeConflictError(
  'KycResubmissionAlreadyRequestedError',
  'A resubmission is already requested for this tier',
);

const KycReferenceOwnerMismatchError = createDomainError<[referenceId: string]>(
  'KycReferenceOwnerMismatchError',
  (referenceId) =>
    `kyc_verification rows sharing referenceId ${referenceId} belong to different users`,
);

const KycReferenceTierMismatchError = createDomainError<[referenceId: string]>(
  'KycReferenceTierMismatchError',
  (referenceId) =>
    `webhook-supplied tier and resolveDecision-supplied tier disagree for referenceId ${referenceId}`,
);

function mapVendorStatus(vendor: KycVendorStatus) {
  switch (vendor) {
    case 'approved':
      return 'approved';
    case 'rejected':
      return 'rejected';
    case 'pending':
      return 'pending';
    case 'not_started':
      return 'not_started';
  }
}

export function isDecided(status: KycStatus) {
  const normalized = normalizeKycStatus(status);
  return (
    normalized === 'approved' || normalized === 'rejected' || normalized === 'manually_overridden'
  );
}

const UNREADABLE_DATE_OF_BIRTH_REASON = 'date_of_birth_unreadable';

const VendorDateOfBirthSchema = z
  .union([z.iso.date(), z.iso.datetime({ offset: true })])
  .transform((value) => value.slice(0, 10));

type VendorDateOfBirth = { dateOfBirth?: string; underage: boolean; unreadable: boolean };

const HIGH_RISK_SIGNAL_KEYS = [
  'duplicateDeviceDetected',
  'highRiskCountryDetected',
] as const satisfies ReadonlyArray<keyof KycRiskSignals>;

function warrantsHighRiskTag(signals: KycRiskSignals): boolean {
  return HIGH_RISK_SIGNAL_KEYS.some((key) => signals[key]);
}

const NO_STEPS_RESOLVED_CHECK: KycCheckResult = { step: 'workflow', status: 'unknown' };

function findIncompleteCheck(checks?: KycCheckResult[]): KycCheckResult | undefined {
  if (checks === undefined) {
    return undefined;
  }
  if (checks.length === 0) {
    return NO_STEPS_RESOLVED_CHECK;
  }
  return checks.find((check) => check.status !== 'approved');
}

function describeIncompleteCheck(check: KycCheckResult): string {
  return `Vendor reported approved but "${check.step}" has not reached a successful state (status: ${check.status})`;
}

export function gateVendorDecision(
  vendorStatus: KycVendorStatus,
  checks: KycCheckResult[] | undefined,
  dob: VendorDateOfBirth,
): { status: KycStatus; reason?: string } {
  if (dob.underage) {
    return { status: 'rejected', reason: UNDERAGE_REASON };
  }
  const status = mapVendorStatus(vendorStatus);
  if (status !== 'approved') {
    return { status };
  }
  const incompleteCheck = findIncompleteCheck(checks);
  if (incompleteCheck) {
    return { status: 'resubmission_requested', reason: describeIncompleteCheck(incompleteCheck) };
  }
  if (dob.unreadable) {
    return { status: 'resubmission_requested', reason: UNREADABLE_DATE_OF_BIRTH_REASON };
  }
  return { status };
}

function toDto(row: KycVerification) {
  return serializeRow(row, {
    dateFields: ['submittedAt', 'decidedAt', 'createdAt', 'updatedAt'],
  });
}

function toSummaryDto(dto: NonNullable<PlayerKycView['basic']['current']>): KycVerificationSummary {
  return {
    tier: dto.tier,
    status: dto.status,
    documentTypes: dto.documentTypes,
    exempt: dto.triggeredBy === 'exemption',
    submittedAt: dto.submittedAt,
    decidedAt: dto.decidedAt,
    createdAt: dto.createdAt,
    updatedAt: dto.updatedAt,
  };
}

function toStandingVerification(dto: NonNullable<PlayerKycView['basic']['current']>) {
  return {
    status: normalizeKycStatus(dto.status),
    provider: dto.provider,
    documentTypes: dto.documentTypes,
    triggeredBy: dto.triggeredBy,
    decidedAt: dto.decidedAt,
    createdAt: dto.createdAt,
  };
}

export function toPlayerSummaryView(view: PlayerKycView): PlayerKycSummaryView {
  const summarizeTier = (tier: PlayerKycView['basic']) => ({
    current: tier.current ? toSummaryDto(tier.current) : null,
    history: tier.history.map(toSummaryDto),
  });
  return {
    basic: summarizeTier(view.basic),
    advanced: summarizeTier(view.advanced),
  };
}

export type KycVerificationDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  audit: AuditWritePort;
  kycAdapter: KycAdapter;
  statusWriter: KycStatusWriter;
  identityReader: IdentityReader;
  platformConfig?: PlatformConfig;
  reKycTrigger?: ReKycTrigger;
  exchangeRateReader?: ExchangeRateReader;
  walletReader: WalletReader;
};

export class KycVerificationService {
  private readonly drizzle: DrizzleService;
  private readonly events: EventBus;
  private readonly audit: AuditWritePort;
  private readonly kycAdapter: KycAdapter;
  private readonly statusWriter: KycStatusWriter;
  private readonly identityReader: IdentityReader;
  private readonly platformConfig?: PlatformConfig;
  private readonly reKycTrigger: ReKycTrigger;
  private readonly exchangeRateReader?: ExchangeRateReader;
  private readonly walletReader: WalletReader;

  constructor(deps: KycVerificationDeps) {
    this.drizzle = deps.drizzle;
    this.events = deps.events;
    this.audit = deps.audit;
    this.kycAdapter = deps.kycAdapter;
    this.statusWriter = deps.statusWriter;
    this.identityReader = deps.identityReader;
    this.platformConfig = deps.platformConfig;
    this.reKycTrigger = deps.reKycTrigger ?? new CumulativeDepositReKycTrigger();
    this.exchangeRateReader = deps.exchangeRateReader;
    this.walletReader = deps.walletReader;
  }

  private get provider() {
    return this.platformConfig?.kyc?.provider ?? DEFAULT_PROVIDER;
  }

  private async emitUpdated(
    trx: KycDb,
    params: {
      userId: User['id'];
      playerId?: Player['id'];
      tier: KycTier;
      status: KycStatus;
      previousStatus: KycStatus | null;
      playerTransition: KycStatusTransition | null;
      actorId: User['id'] | null;
      reason: string | null;
      source: 'vendor' | 'manual' | 'webhook' | 'reverify' | 'exemption';
      auditRecorded?: true;
    },
  ) {
    if (params.tier === 'basic' && !params.playerTransition && !params.playerId) {
      return;
    }
    if (params.tier === 'advanced' && params.previousStatus === params.status) {
      return;
    }
    await this.events.emitInTransaction(trx, 'compliance.kyc.updated', {
      userId: params.userId,
      playerId:
        params.playerTransition?.playerId ??
        params.playerId ??
        (await this.identityReader.getPlayerIdByUserId(params.userId, trx)),
      actorId: params.actorId,
      status: params.status,
      previousStatus:
        params.playerTransition?.previousStatus ?? params.previousStatus ?? 'not_started',
      reason: params.reason,
      source: params.source,
      tier: params.tier,
      ...(params.auditRecorded ? { auditRecorded: true } : {}),
    });
  }

  async submit(userId: User['id'], input: SubmitKycInput, meta?: ClientMeta) {
    const opened = await this.openSubmission(userId, input.tier);
    if (!opened.claim) {
      return { ...toDto(opened.previous), verificationUrl: undefined };
    }
    const { claim } = opened;
    try {
      const result = await this.kycAdapter.submit(
        userId,
        input.documents.map((d) => ({ type: d.type, frontUrl: d.frontUrl, backUrl: d.backUrl })),
        input.tier,
      );
      return await this.recordSubmission({ claim, input, meta, result });
    } catch (err) {
      await endKycSubmissionClaim(this.drizzle.db, claim).catch((releaseErr: unknown) =>
        logger.error({ err: releaseErr, userId, tier: input.tier }, 'kyc claim release failed'),
      );
      throw err;
    }
  }

  private openSubmission(userId: User['id'], tier: KycTier) {
    return withKycSubmitLock(this.drizzle.db, userId, tier, async (trx) => {
      const previous = await this.latestVerification(userId, tier, trx);
      if (previous && KYC_IN_PROGRESS_STATUSES.has(previous.status)) {
        logger.info(
          { userId, tier, existingId: previous.id },
          'kyc submit collapsed onto an in-flight session',
        );
        return { claim: null, previous };
      }
      return { claim: await takeKycSubmissionClaim(trx, userId, tier) };
    });
  }

  private recordSubmission({ claim, input, result, meta }: KycSubmission) {
    const { userId, tier } = claim;
    const dob = this.readVendorDateOfBirth(result.referenceId, result.dateOfBirth);
    return withKycSubmitLock(this.drizzle.db, userId, tier, async (trx) => {
      const ended = await endKycSubmissionClaim(trx, claim);
      const latest = await this.latestVerification(userId, tier, trx);
      const superseded = await supersedesKycSubmission(trx, latest, claim, ended);
      const { status, reason } = gateVendorDecision(result.status, result.checks, dob);
      const outcome = {
        provider: this.provider,
        referenceId: result.referenceId,
        status,
        documentTypes: input.documents.map((d) => d.type),
        decisionReason: reason ?? null,
        checks: result.checks ?? null,
        decidedAt: isDecided(status) ? new Date() : null,
      };
      if (superseded && !dob.underage) {
        logger.warn(
          { userId, tier, referenceId: result.referenceId, latestReferenceId: latest?.referenceId },
          'kyc submission result closed: a later verification of the tier stands',
        );
        const closed = await closeSupersededKycSubmission(trx, claim, outcome);
        return { ...toDto(latest ?? closed), verificationUrl: undefined };
      }
      const row = await insertKycSubmission(trx, claim, outcome, { asLatest: dob.underage });
      await this.announceSubmission(trx, { previous: latest, row, meta }, dob);
      return { ...toDto(row), verificationUrl: result.verificationUrl };
    });
  }

  private async announceSubmission(
    trx: KycDb,
    { previous, row, meta }: RecordedKycSubmission,
    dob: VendorDateOfBirth,
  ) {
    const { userId, tier, status, referenceId } = row;
    const attribution = { actorId: null, source: 'vendor' as const };
    const playerTransition =
      tier === 'basic' ? await this.statusWriter.setStatus(userId, status, attribution, trx) : null;
    await this.emitUpdated(trx, {
      ...attribution,
      userId,
      tier,
      status,
      previousStatus: previous?.status ?? null,
      playerTransition,
      reason: row.decisionReason,
    });
    const playerId =
      playerTransition?.playerId ?? (await this.identityReader.getPlayerIdByUserId(userId, trx));
    await this.events.emitInTransaction(trx, 'compliance.kyc.submitted', {
      userId,
      playerId,
      referenceId,
      provider: this.provider,
      tier,
      ip: meta?.ip ?? null,
      userAgent: meta?.userAgent ?? null,
    });
    await this.applyVendorDateOfBirth(trx, {
      dob,
      signal: { userId, playerId, referenceId, tier },
      approvals: status === 'approved' ? [row] : [],
    });
  }

  async reconcile(
    referenceId: string,
    vendorStatus: KycVendorStatus,
    opts: KycVendorDecisionDetails & { tier?: KycTier; dateOfBirth?: string } = {},
  ) {
    const dob = this.readVendorDateOfBirth(referenceId, opts.dateOfBirth);
    const outcomes = await withKycReferenceLock(this.drizzle.db, referenceId, async (trx) => {
      const rows = await trx
        .select()
        .from(kycVerification)
        .where(eq(kycVerification.referenceId, referenceId))
        .orderBy(desc(kycVerification.createdAt))
        .for('update');
      const [firstRow] = rows;
      if (!firstRow) {
        return [];
      }
      const ownerUserId = firstRow.userId;
      if (rows.some((row) => row.userId !== ownerUserId)) {
        throw new KycReferenceOwnerMismatchError(referenceId);
      }
      const targetRows = opts.tier ? rows.filter((row) => row.tier === opts.tier) : rows;
      const reconciled: KycReconcileOutcome[] = [];
      for (const row of targetRows) {
        reconciled.push(await this.reconcileRow(trx, row, { ...opts, vendorStatus, dob }));
      }

      const anyChanged = reconciled.some((outcome) => outcome.changed);
      const datedRepeat =
        dob.dateOfBirth !== undefined && reconciled.some((outcome) => outcome.repeatsApproval);
      const [primaryOutcome] = reconciled;
      const highRisk = anyChanged && opts.riskSignals && warrantsHighRiskTag(opts.riskSignals);
      if (
        !primaryOutcome ||
        !(anyChanged || datedRepeat) ||
        (dob.dateOfBirth === undefined && !highRisk)
      ) {
        return reconciled;
      }
      const signal = {
        userId: ownerUserId,
        playerId: await this.identityReader.getPlayerIdByUserId(ownerUserId, trx),
        referenceId,
        tier: primaryOutcome.row.tier,
      };
      await this.applyVendorDateOfBirth(trx, {
        dob,
        signal,
        approvals: reconciled
          .filter(({ row, changed, repeatsApproval }) =>
            changed ? row.status === 'approved' : repeatsApproval,
          )
          .map((outcome) => outcome.row),
      });
      if (opts.riskSignals && highRisk) {
        await this.events.emitInTransaction(trx, 'compliance.kyc.high_risk_signal_detected', {
          ...signal,
          vpnOrTorDetected: opts.riskSignals.vpnOrTorDetected,
          dataCenterIpDetected: opts.riskSignals.dataCenterIpDetected,
          duplicateDeviceDetected: opts.riskSignals.duplicateDeviceDetected,
          highRiskCountryDetected: opts.riskSignals.highRiskCountryDetected,
        });
      }

      return reconciled;
    });

    if (outcomes.length === 0) {
      return null;
    }

    const primary = outcomes.find((outcome) => outcome.changed) ?? outcomes[0];
    return primary ? toDto(primary.row) : null;
  }

  private async reconcileRow(
    trx: KycDb,
    row: KycVerification,
    { dob, ...decision }: KycReconcileDecision,
  ): Promise<KycReconcileOutcome> {
    const persistedChecks = decision.checks ?? row.checks ?? undefined;
    const gated = gateVendorDecision(decision.vendorStatus, persistedChecks, dob);
    const status = gated.status;
    const reasonFromThisReconcile = gated.reason ?? decision.reason;
    const decisionReason = reasonFromThisReconcile ?? row.decisionReason;

    if (
      isHeldUnderage(row) ||
      (isSupersededKycSubmission(row) && !dob.underage) ||
      (row.status === status &&
        row.decidedAt &&
        (!dob.underage || row.decisionReason === UNDERAGE_REASON))
    ) {
      const repeatsApproval = row.status === 'approved' && status === 'approved';
      return { row, changed: false, repeatsApproval };
    }

    const isStale =
      !!decision.receivedAt &&
      !!row.decisionReceivedAt &&
      decision.receivedAt < row.decisionReceivedAt;
    if (isStale && !dob.underage) {
      logger.warn(
        {
          referenceId: row.referenceId,
          incoming: decision.receivedAt,
          current: row.decisionReceivedAt,
        },
        'stale KYC decision refused: a newer decision is already applied for this reference',
      );
      return { row, changed: false, repeatsApproval: false };
    }

    const previousStatus = dob.underage
      ? ((await this.latestVerification(row.userId, row.tier, trx))?.status ?? null)
      : row.status;
    const updated = findOneOrThrow(
      await trx
        .update(kycVerification)
        .set({
          status,
          decisionReason,
          documentTypes: decision.documentTypes ?? row.documentTypes,
          riskSignals: decision.riskSignals ?? row.riskSignals,
          checks: persistedChecks ?? null,
          decidedAt: isDecided(status) ? new Date() : row.decidedAt,
          decisionReceivedAt: decision.receivedAt ?? row.decisionReceivedAt,
          ...(dob.underage ? { createdAt: sql`clock_timestamp()` } : {}),
        })
        .where(eq(kycVerification.id, row.id))
        .returning(),
      new KycVerificationNotFoundError(row.id),
    );
    const playerTransition =
      row.tier === 'basic'
        ? await this.statusWriter.setStatus(
            row.userId,
            status,
            { actorId: null, source: 'webhook', reason: reasonFromThisReconcile },
            trx,
          )
        : null;
    await this.emitUpdated(trx, {
      userId: row.userId,
      tier: row.tier,
      status,
      previousStatus,
      playerTransition,
      actorId: null,
      reason: reasonFromThisReconcile ?? null,
      source: 'webhook',
    });
    return { row: updated, changed: true, repeatsApproval: false };
  }

  async syncDecision(
    referenceId: string,
    status: KycVendorStatus,
    receivedAt?: Date,
    webhookTier?: KycTier,
  ) {
    const riskSignals = this.kycAdapter.resolveRiskSignals
      ? await this.kycAdapter.resolveRiskSignals(referenceId)
      : undefined;
    if (!this.kycAdapter.resolveDecision) {
      return this.reconcile(referenceId, status, { tier: webhookTier, riskSignals, receivedAt });
    }
    const decision = await this.kycAdapter.resolveDecision(referenceId);
    if (webhookTier && decision.tier && webhookTier !== decision.tier) {
      throw new KycReferenceTierMismatchError(referenceId);
    }
    return this.reconcile(referenceId, decision.status, {
      tier: webhookTier ?? decision.tier,
      reason: decision.decisionReason,
      documentTypes: decision.documentTypes,
      checks: decision.checks,
      riskSignals,
      receivedAt,
      dateOfBirth: decision.dateOfBirth,
    });
  }

  private readVendorDateOfBirth(referenceId: string, raw: string | undefined): VendorDateOfBirth {
    if (raw === undefined) {
      return { underage: false, unreadable: false };
    }
    const parsed = VendorDateOfBirthSchema.safeParse(raw);
    if (!parsed.success) {
      logger.warn({ referenceId }, 'KYC vendor date of birth is not an ISO date');
      return { underage: false, unreadable: true };
    }
    return {
      dateOfBirth: parsed.data,
      underage: !isAdultDateOfBirth(
        parsed.data,
        new Date(),
        resolveMinPlayerAge(this.platformConfig),
      ),
      unreadable: false,
    };
  }

  private async applyVendorDateOfBirth(
    trx: KycDb,
    {
      dob,
      signal,
      approvals,
    }: {
      dob: VendorDateOfBirth;
      signal: { userId: User['id']; playerId: string | null; referenceId: string; tier: KycTier };
      approvals: KycVerification[];
    },
  ) {
    if (dob.underage) {
      await this.events.emitInTransaction(trx, 'compliance.kyc.underage_detected', signal);
      return;
    }
    if (dob.dateOfBirth === undefined || !this.identityReader.getPlayerDateOfBirthByUserId) {
      return;
    }
    if (
      await this.fillDeclaredDateOfBirth(trx, { dateOfBirth: dob.dateOfBirth, signal, approvals })
    ) {
      return;
    }
    const declared = await this.identityReader.getPlayerDateOfBirthByUserId(signal.userId, trx);
    if (declared !== null && declared !== dob.dateOfBirth) {
      await this.events.emitInTransaction(trx, 'compliance.kyc.dob_mismatch_detected', signal);
    }
  }

  private async fillDeclaredDateOfBirth(
    trx: KycDb,
    {
      dateOfBirth,
      signal,
      approvals,
    }: {
      dateOfBirth: string;
      signal: { userId: User['id']; referenceId: string };
      approvals: KycVerification[];
    },
  ): Promise<boolean> {
    if (!(await this.approvalStands(trx, signal.userId, approvals))) {
      return false;
    }
    const playerId = await this.statusWriter.fillDateOfBirth?.(signal.userId, dateOfBirth, trx);
    if (!playerId) {
      return false;
    }
    await this.audit.recordInTransaction(trx, {
      actorType: 'system',
      action: 'player.profile.updated',
      resourceType: 'player',
      resourceId: playerId,
      before: { dateOfBirth: null },
      after: { dateOfBirth },
      correlationId: signal.referenceId,
    });
    return true;
  }

  async getForPlayer(userId: User['id']): Promise<PlayerKycView> {
    const rows = await this.drizzle.db
      .select()
      .from(kycVerification)
      .where(eq(kycVerification.userId, userId))
      .orderBy(desc(kycVerification.createdAt));
    const viewOf = (tier: KycTier) => {
      const history = rows.filter((row) => row.tier === tier);
      const current = history.find((row) => !isSupersededKycSubmission(row));
      return { current: current ? toDto(current) : null, history: history.map(toDto) };
    };
    return { basic: viewOf('basic'), advanced: viewOf('advanced') };
  }

  async getKycStanding(userId: User['id']) {
    const [kycStatus, view] = await Promise.all([
      this.identityReader.getPlayerKycStatusByUserId(userId),
      this.getForPlayer(userId),
    ]);
    if (!kycStatus) {
      return null;
    }
    return {
      kycStatus: normalizeKycStatus(kycStatus),
      basic: view.basic.current ? toStandingVerification(view.basic.current) : null,
      advanced: view.advanced.current ? toStandingVerification(view.advanced.current) : null,
      basicDecisionReason: view.basic.current?.decisionReason ?? null,
      advancedDecisionReason: view.advanced.current?.decisionReason ?? null,
    };
  }

  private async unpricedCurrencies(
    rows: readonly { currency: string; total: string }[],
    pivotCurrency: string,
  ): Promise<string[]> {
    const others = rows.filter((row) => row.currency.toUpperCase() !== pivotCurrency.toUpperCase());
    const checked = await mapConcurrent(others, 5, async (row) => ({
      currency: row.currency,
      priced: this.exchangeRateReader
        ? (await this.exchangeRateReader.convert(row.total, row.currency, pivotCurrency)) !== null
        : false,
    }));
    return checked.filter((row) => !row.priced).map((row) => row.currency);
  }

  private async isReverifyCandidate(
    userId: User['id'],
    current: { kycStatus: KycStatus } | undefined,
    tx: KycDb,
  ) {
    if (!current || normalizeKycStatus(current.kycStatus) !== 'approved') {
      return false;
    }
    const latest = await this.latestVerification(userId, 'basic', tx);
    if (latest?.triggeredBy === 'exemption') {
      return false;
    }
    return !(latest?.triggeredBy === 'manual' && latest.status === 'approved');
  }

  async handleDeposit(userId: User['id']) {
    const [standing] = await this.drizzle.db
      .select({ kycStatus: player.kycStatus })
      .from(player)
      .where(eq(player.userId, userId));
    if (!(await this.isReverifyCandidate(userId, standing, this.drizzle.db))) {
      return;
    }

    const depositsByCurrency = await this.walletReader.getDepositsByCurrency(userId);
    const pivotCurrency = resolveExchangeRatePivot(this.platformConfig?.exchangeRate);
    const totalDeposits = await sumInPivot(
      depositsByCurrency,
      pivotCurrency,
      this.exchangeRateReader,
    );
    if (totalDeposits === null) {
      const unpriced = await this.unpricedCurrencies(depositsByCurrency, pivotCurrency);
      const err = new Error(
        `handleDeposit: no rate for ${unpriced.join(', ')} into ${pivotCurrency}`,
      );
      logger.error(
        { err, userId, unpriced, pivotCurrency },
        'handleDeposit: could not price a deposit currency, skipping re-KYC evaluation',
      );
      reportError(err, { userId, extra: { unpriced, pivotCurrency } });
      return;
    }

    await withKycSubmitLock(this.drizzle.db, userId, 'basic', async (trx) => {
      await refuseLiveKycSubmission(trx, userId, 'basic');
      const [current] = await trx
        .select({ id: player.id, kycStatus: player.kycStatus })
        .from(player)
        .where(eq(player.userId, userId))
        .for('update');
      if (!current || !(await this.isReverifyCandidate(userId, current, trx))) {
        return;
      }

      const [lastFire] = await trx
        .select({ triggerDeposits: kycVerification.triggerDeposits })
        .from(kycVerification)
        .where(
          and(
            eq(kycVerification.userId, userId),
            eq(kycVerification.tier, 'basic'),
            eq(kycVerification.triggeredBy, 'reverify_threshold'),
          ),
        )
        .orderBy(desc(kycVerification.createdAt))
        .limit(1);

      const snapshot = {
        totalDeposits,
        currency: pivotCurrency,
        lastTriggeredDeposits: lastFire?.triggerDeposits ?? '0',
      };
      const thresholds = this.platformConfig?.kyc?.reverifyThresholds;
      if (!this.reKycTrigger.requiresReverify(snapshot, thresholds)) {
        return;
      }

      const reason = `Cumulative deposits ${totalDeposits} ${snapshot.currency} crossed the re-KYC threshold`;
      await trx.insert(kycVerification).values({
        userId,
        provider: this.provider,
        referenceId: `reverify-${randomUUID()}`,
        tier: 'basic',
        status: 'resubmission_requested',
        documentTypes: [],
        triggeredBy: 'reverify_threshold',
        triggerDeposits: totalDeposits,
        decisionReason: reason,
      });
      const playerTransition = await this.statusWriter.setStatus(
        userId,
        'resubmission_requested',
        {
          actorId: null,
          source: 'reverify',
          reason,
        },
        trx,
      );
      await this.emitUpdated(trx, {
        userId,
        tier: 'basic',
        status: 'resubmission_requested',
        previousStatus: current.kycStatus,
        playerTransition,
        actorId: null,
        reason,
        source: 'reverify',
      });
      await this.events.emitInTransaction(trx, 'compliance.kyc.reverify_required', {
        userId,
        playerId: current.id,
        reason,
        tier: 'basic',
      });
    });
  }

  private async applyManualDecision(
    trx: KycDb,
    params: {
      userId: User['id'];
      status: KycStatus;
      reason: string;
      actorId: User['id'];
      tier: KycTier;
      referenceIdPrefix: string;
      decidedAt: Date | null;
    },
  ) {
    const inserted = findOneOrThrow(
      await trx
        .insert(kycVerification)
        .values({
          userId: params.userId,
          provider: MANUAL_PROVIDER,
          referenceId: `${params.referenceIdPrefix}-${params.userId}-${randomUUID()}`,
          tier: params.tier,
          status: params.status,
          documentTypes: [],
          triggeredBy: 'manual',
          decisionReason: params.reason,
          decidedAt: params.decidedAt,
        })
        .returning(),
      new KycVerificationNotFoundError(params.userId),
    );
    const playerTransition =
      params.tier === 'basic'
        ? await this.statusWriter.setStatus(
            params.userId,
            params.status,
            { actorId: params.actorId, reason: params.reason, source: 'manual' },
            trx,
          )
        : null;
    return { row: toDto(inserted), playerTransition };
  }

  async requestResubmission(
    userId: User['id'],
    tier: KycTier,
    reason: string,
    actorId: User['id'],
  ) {
    const outcome = await this.lockedResubmissionRequest({ userId, tier, reason, actorId });
    if (!outcome.row) {
      throw new KycVerificationNotFoundError(userId);
    }
    return outcome.row;
  }

  async assertEnhancedKycRequestable(userId: User['id']) {
    const latest = await this.latestVerification(userId, 'advanced');
    if (latest?.status === 'resubmission_requested') {
      throw new KycResubmissionAlreadyRequestedError();
    }
    if (latest && KYC_IN_PROGRESS_STATUSES.has(latest.status)) {
      throw new KycVerificationInProgressError();
    }
  }

  async requestEnhancedKyc({
    userId,
    reason,
    actorId,
  }: {
    userId: User['id'];
    reason: string;
    actorId: User['id'];
  }) {
    const { changed } = await this.lockedResubmissionRequest({
      userId,
      tier: 'advanced',
      reason,
      actorId,
    });
    return { changed };
  }

  private lockedResubmissionRequest(params: {
    userId: User['id'];
    tier: KycTier;
    reason: string;
    actorId: User['id'];
  }) {
    return withKycSubmitLock(this.drizzle.db, params.userId, params.tier, (trx) =>
      this.applyResubmissionRequest(trx, params),
    );
  }

  private async applyResubmissionRequest(
    trx: KycDb,
    {
      userId,
      tier,
      reason,
      actorId,
    }: {
      userId: User['id'];
      tier: KycTier;
      reason: string;
      actorId: User['id'];
    },
  ) {
    const current = await this.requirePlayerRowForUpdate(userId, trx);
    await refuseLiveKycSubmission(trx, userId, tier);
    const latest = await this.latestVerification(userId, tier, trx);
    const currentStatus = tier === 'basic' ? current.kycStatus : latest?.status;
    if (currentStatus === 'resubmission_requested') {
      return { row: latest ? toDto(latest) : null, changed: false };
    }
    if (latest && KYC_IN_PROGRESS_STATUSES.has(latest.status)) {
      throw new KycVerificationInProgressError();
    }
    const applied = await this.applyManualDecision(trx, {
      userId,
      tier,
      status: 'resubmission_requested',
      reason,
      actorId,
      referenceIdPrefix: 'manual-resubmit',
      decidedAt: null,
    });
    await this.emitUpdated(trx, {
      userId,
      tier,
      status: 'resubmission_requested',
      previousStatus: currentStatus ?? null,
      playerTransition: applied.playerTransition,
      actorId,
      reason,
      source: 'manual',
    });
    return { row: applied.row, changed: true };
  }

  async overrideStatus(
    userId: User['id'],
    tier: KycTier,
    status: KycOverrideStatus,
    reason: string,
    actorId: User['id'],
  ) {
    const outcome = await withKycSubmitLock(this.drizzle.db, userId, tier, async (trx) => {
      const current = await this.requirePlayerRowForUpdate(userId, trx);
      const latest = await this.latestVerification(userId, tier, trx);
      const currentStatus = tier === 'basic' ? current.kycStatus : latest?.status;
      if (
        latest &&
        currentStatus &&
        normalizeKycStatus(currentStatus) === normalizeKycStatus(status)
      ) {
        return {
          row: toDto(latest),
          playerTransition: null,
          previousStatus: currentStatus ?? null,
          changed: false,
        };
      }
      const applied = await this.applyManualDecision(trx, {
        userId,
        tier,
        status,
        reason,
        actorId,
        referenceIdPrefix: 'manual-override',
        decidedAt: isDecided(status) ? new Date() : null,
      });
      await this.emitUpdated(trx, {
        userId,
        playerId: current.id,
        tier,
        status,
        previousStatus: currentStatus ?? null,
        playerTransition: applied.playerTransition,
        actorId,
        reason,
        source: 'manual',
      });
      return { ...applied, previousStatus: currentStatus ?? null, changed: true };
    });
    return outcome.row;
  }

  async bulkApprove(
    userIds: User['id'][],
    tier: KycTier,
    reason: string,
    actorId: User['id'],
  ): Promise<BulkApproveKycResult[]> {
    return mapConcurrent(userIds, BULK_APPROVE_CONCURRENCY, async (userId) => {
      try {
        await this.overrideStatus(userId, tier, 'approved', reason, actorId);
        return { userId, success: true, error: null };
      } catch (err) {
        logger.error({ err, userId }, 'bulk KYC approve failed for player');
        return { userId, success: false, error: 'Failed to approve KYC' };
      }
    });
  }

  async applyExemption(
    userId: User['id'],
    params: { countryCode: string | null; reason: 'global_disabled' | 'country_exempt' },
  ): Promise<void> {
    await withKycSubmitLock(this.drizzle.db, userId, 'basic', async (trx) => {
      const current = await this.requirePlayerRowForUpdate(userId, trx);
      const existing = await this.latestVerification(userId, 'basic', trx);
      if (existing) {
        return;
      }
      await refuseLiveKycSubmission(trx, userId, 'basic');

      const decisionReason =
        params.reason === 'global_disabled'
          ? 'KYC is globally disabled'
          : `Country ${params.countryCode ?? 'unknown'} is exempt from KYC`;
      findOneOrThrow(
        await trx
          .insert(kycVerification)
          .values({
            userId,
            provider: 'exemption',
            referenceId: `exemption-${params.countryCode ?? 'global'}`,
            tier: 'basic',
            status: 'approved',
            documentTypes: [],
            triggeredBy: 'exemption',
            decisionReason,
            decidedAt: new Date(),
          })
          .returning(),
        new KycVerificationNotFoundError(userId),
      );
      const playerTransition = await this.statusWriter.setStatus(
        userId,
        'approved',
        { actorId: null, source: 'exemption' },
        trx,
      );
      await this.audit.recordInTransaction(trx, {
        actorType: 'system',
        action: 'compliance.kyc.updated',
        resourceType: 'player',
        resourceId: playerTransition?.playerId ?? current.id,
        before: { kycStatus: current.kycStatus, tier: 'basic' },
        after: {
          kycStatus: 'approved',
          tier: 'basic',
          reason: decisionReason,
          source: 'exemption',
        },
      });
      await this.emitUpdated(trx, {
        userId,
        playerId: playerTransition?.playerId ?? current.id,
        tier: 'basic',
        status: 'approved',
        previousStatus: current.kycStatus,
        playerTransition,
        actorId: null,
        reason: decisionReason,
        source: 'exemption',
        auditRecorded: true,
      });
    });
  }

  private async requirePlayerRowForUpdate(userId: User['id'], tx: KycDb) {
    const rows = await tx
      .select({ id: player.id, kycStatus: player.kycStatus })
      .from(player)
      .where(eq(player.userId, userId))
      .for('update');
    const row = rows[0];
    if (!row) {
      throw new PlayerNotFoundError(userId);
    }
    return row;
  }

  private async approvalStands(
    trx: KycDb,
    userId: User['id'],
    approvals: KycVerification[],
  ): Promise<boolean> {
    if (approvals.length === 0) {
      return false;
    }
    const [lockedPlayer] = await trx
      .select({ id: player.id })
      .from(player)
      .where(eq(player.userId, userId))
      .for('update');
    if (!lockedPlayer) {
      return false;
    }
    const latest: (KycVerification | null)[] = [];
    for (const tier of KYC_TIERS) {
      latest.push(await this.latestVerification(userId, tier, trx));
    }
    const basicPassed = latest.some(
      (row) =>
        row?.tier === 'basic' &&
        (normalizeKycStatus(row.status) === 'approved' || row.status === 'manually_overridden'),
    );
    const heldUnderage = latest.some((row) => row !== null && isHeldUnderage(row));
    return (
      basicPassed &&
      !heldUnderage &&
      approvals.some((approval) => latest.some((row) => row?.id === approval.id))
    );
  }

  private async latestVerification(userId: User['id'], tier: KycTier, tx: KycDb = this.drizzle.db) {
    const rows = await tx
      .select()
      .from(kycVerification)
      .where(
        and(
          eq(kycVerification.userId, userId),
          eq(kycVerification.tier, tier),
          isStandingKycVerification,
        ),
      )
      .orderBy(desc(kycVerification.createdAt))
      .limit(1);
    return rows[0] ?? null;
  }
}
