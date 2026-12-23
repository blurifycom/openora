import { createHash } from 'node:crypto';
import { implement, ORPCError } from '@orpc/server';
import {
  AdminGuard,
  assertRateLimit,
  createEventStreamGenerator,
  getUserId,
  mapErrors,
  type OssContext,
} from '@openora/core/server';
import {
  MINUTE_MS,
  GameBulkTooManyGamesError,
  RATE_LIMIT_KEYS,
  makeRateLimitKey,
  type AuditWritePort,
  type JobQueueAdapter,
  type KycAdapter,
  type KycWebhookVerifier,
  type QueueName,
  type RateLimitKey,
  type RateLimiterAdapter,
  type RealtimeTransport,
  type User,
} from '@openora/core/contracts';
import {
  KycApprovalRefusalReasonSchema,
  complianceContract,
  type BulkApproveKycInput,
  type BulkApproveKycOutput,
  type KycOverrideStatus,
  type KycStatusUpdate,
} from '../contract/index.js';
import {
  ComplianceService,
  GameGeoRuleNotFoundError,
  GeoRuleGameNotFoundError,
  GeoRuleProviderNotFoundError,
  ProviderGeoRuleNotFoundError,
  CountryRuleConfirmationRequiredError,
  MirrorTargetNotApprovedError,
  CountryRuleVersionConflictError,
  GlobalKycConfigVersionConflictError,
  LicensedJurisdictionBlacklistError,
  LimitNotFoundError,
  LimitOwnershipError,
} from '../service/compliance.service.js';
import {
  KycVerificationInProgressError,
  KycVerificationService,
  PlayerNotFoundError,
  toPlayerSummaryView,
} from '../service/kyc.service.js';
import {
  RgService,
  ExclusionNotFoundError,
  ActiveExclusionError,
  CoolingOffLiftDisabledError,
  PermanentExclusionLiftError,
  ExclusionPeriodNotElapsedError,
  LimitRaiseNotAllowedError,
  LimitOrderingViolationError,
  RgLimitCurrencyUnresolvedError,
  LimitTwinCurrencyError,
  UnpriceableLimitCurrencyError,
} from '../service/rg.service.js';
import { RgMonitoringService } from '../service/rg-monitoring.service.js';
import {
  RgSelfServiceService,
  CooldownNotElapsedError,
  LimitChangeExpiredError,
  NoPendingLimitChangeError,
} from '../service/rg-self-service.service.js';

const GEO_CHECK_RATE_LIMIT = { limit: 60, windowMs: MINUTE_MS };

const RG_SELF_PROTECTION = { allowPendingTwoFactorSetup: true } as const;

export function kycStatusChannel(userId: User['id']): string {
  return `compliance:kyc-status:${userId}`;
}

function createKycStatusStream(
  realtime: RealtimeTransport,
  userId: User['id'],
  signal: AbortSignal | undefined,
): AsyncGenerator<KycStatusUpdate> {
  return createEventStreamGenerator(
    (push) => realtime.subscribe<KycStatusUpdate>(kycStatusChannel(userId), push),
    { signal },
  );
}

function assertDirectKycDecision(status: KycOverrideStatus, refuseApproval: boolean): void {
  if (refuseApproval && status === 'approved') {
    throw new ORPCError('FORBIDDEN', {
      message:
        'One admin cannot approve KYC. Use the request and approve flow, where a second person decides',
      data: { reason: KycApprovalRefusalReasonSchema.enum.second_approver_required },
    });
  }
}

async function bulkApproveWithAudit(
  kyc: KycVerificationService,
  audit: AuditWritePort,
  { userIds, tier, reason }: BulkApproveKycInput,
  actorId: User['id'],
): Promise<BulkApproveKycOutput> {
  const results = await kyc.bulkApprove(userIds, tier, reason, actorId);
  await audit.record({
    actorId,
    actorType: 'admin',
    action: 'compliance.kyc.bulk_approve',
    resourceType: 'compliance',
    resourceId: null,
    after: { tier, reason, results },
  });
  return { results };
}

export function createComplianceRouter({
  compliance,
  adminGuard,
  audit,
  kyc,
  kycAdapter,
  webhookVerifier,
  jobQueue,
  kycDecisionSyncQueue,
  limiter,
  realtime,
  rg,
  rgMonitoring,
  rgSelfService,
  requireApprovalForDirectKycOverride = false,
  refuseDirectKycApproval = false,
}: {
  requireApprovalForDirectKycOverride?: boolean;
  refuseDirectKycApproval?: boolean;
  rg: RgService;
  rgMonitoring: RgMonitoringService;
  rgSelfService: RgSelfServiceService;
  compliance: ComplianceService;
  adminGuard: AdminGuard;
  audit: AuditWritePort;
  kyc: KycVerificationService;
  kycAdapter: KycAdapter;
  webhookVerifier: KycWebhookVerifier;
  jobQueue: JobQueueAdapter;
  kycDecisionSyncQueue: QueueName;
  limiter: RateLimiterAdapter<RateLimitKey>;
  realtime: RealtimeTransport;
}) {
  const os = implement(complianceContract).$context<OssContext>();

  return os.router({
    getLimits: os.getLimits.handler(({ context }) =>
      rgSelfService.getLimits(getUserId(context, RG_SELF_PROTECTION)),
    ),

    upsertLimit: os.upsertLimit.handler(({ input, context }) => {
      return mapErrors(
        {
          BAD_REQUEST: UnpriceableLimitCurrencyError,
          CONFLICT: [LimitOrderingViolationError, RgLimitCurrencyUnresolvedError],
        },
        () =>
          rgSelfService.upsertLimit(
            getUserId(context, RG_SELF_PROTECTION),
            input,
            context.clientMeta,
          ),
      );
    }),

    deleteLimit: os.deleteLimit.handler(({ input, context }) => {
      return mapErrors({ NOT_FOUND: LimitNotFoundError, FORBIDDEN: LimitOwnershipError }, () =>
        rgSelfService.requestLimitRemoval(input.id, getUserId(context), context.clientMeta),
      );
    }),

    geoCheck: os.geoCheck.handler(async ({ context }) => {
      const { ip } = context.clientMeta;
      await assertRateLimit(
        limiter,
        makeRateLimitKey(RATE_LIMIT_KEYS.GEO_CHECK_IP, ip ?? 'unknown'),
        GEO_CHECK_RATE_LIMIT,
      );
      return compliance.visitorGeoCheck(ip ?? '127.0.0.1');
    }),

    addGeoRule: os.addGeoRule.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(
        context,
        'regulatory-overview',
        'manage-country-rules',
      );
      return mapErrors(
        {
          CONFLICT: [
            CountryRuleConfirmationRequiredError,
            CountryRuleVersionConflictError,
            LicensedJurisdictionBlacklistError,
            MirrorTargetNotApprovedError,
          ],
        },
        () => compliance.addGeoRule(input, userId, { ip, userAgent }),
      );
    }),

    listGeoRules: os.listGeoRules.handler(async ({ context }) => {
      await adminGuard.assert(context, 'regulatory-overview', 'view');
      return compliance.listGeoRules();
    }),

    upsertGameGeoRules: os.upsertGameGeoRules.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(
        context,
        'compliance',
        'manage-geo',
      );
      return mapErrors({ NOT_FOUND: GeoRuleGameNotFoundError }, () =>
        compliance.upsertGameGeoRules(input, userId, { ip, userAgent }),
      );
    }),

    deleteGameGeoRules: os.deleteGameGeoRules.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(
        context,
        'compliance',
        'manage-geo',
      );
      return mapErrors({ NOT_FOUND: GameGeoRuleNotFoundError }, () =>
        compliance.deleteGameGeoRules(input, userId, { ip, userAgent }),
      );
    }),

    listGameGeoRules: os.listGameGeoRules.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'compliance', 'view');
      return compliance.listGameGeoRules(input);
    }),

    bulkRestrictGameGeoRules: os.bulkRestrictGameGeoRules.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(
        context,
        'compliance',
        'manage-geo',
      );
      return mapErrors({ BAD_REQUEST: GameBulkTooManyGamesError }, () =>
        compliance.bulkRestrictGameGeoRules(input, userId, { ip, userAgent }),
      );
    }),

    bulkUnrestrictGameGeoRules: os.bulkUnrestrictGameGeoRules.handler(
      async ({ input, context }) => {
        const { userId, ip, userAgent } = await adminGuard.assert(
          context,
          'compliance',
          'manage-geo',
        );
        return mapErrors({ BAD_REQUEST: GameBulkTooManyGamesError }, () =>
          compliance.bulkUnrestrictGameGeoRules(input, userId, { ip, userAgent }),
        );
      },
    ),

    getBlockedCountries: os.getBlockedCountries.handler(async ({ context }) => {
      await adminGuard.assert(context, 'compliance', 'view');
      return { countryCodes: await compliance.listGloballyBlockedCountries() };
    }),

    upsertProviderGeoRules: os.upsertProviderGeoRules.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(
        context,
        'compliance',
        'manage-geo',
      );
      return mapErrors({ NOT_FOUND: GeoRuleProviderNotFoundError }, () =>
        compliance.upsertProviderGeoRules(input, userId, { ip, userAgent }),
      );
    }),

    deleteProviderGeoRules: os.deleteProviderGeoRules.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(
        context,
        'compliance',
        'manage-geo',
      );
      return mapErrors({ NOT_FOUND: ProviderGeoRuleNotFoundError }, () =>
        compliance.deleteProviderGeoRules(input, userId, { ip, userAgent }),
      );
    }),

    listProviderGeoRules: os.listProviderGeoRules.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'compliance', 'view');
      return compliance.listProviderGeoRules(input);
    }),

    upsertCountryRule: os.upsertCountryRule.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(
        context,
        'regulatory-overview',
        'manage-country-rules',
      );
      return mapErrors(
        {
          CONFLICT: [
            CountryRuleConfirmationRequiredError,
            CountryRuleVersionConflictError,
            LicensedJurisdictionBlacklistError,
            MirrorTargetNotApprovedError,
          ],
        },
        () => compliance.upsertCountryRule(input, userId, { ip, userAgent }),
      );
    }),

    listCountryRules: os.listCountryRules.handler(async ({ context }) => {
      await adminGuard.assert(context, 'regulatory-overview', 'view');
      return compliance.listCountryRules();
    }),

    getGlobalKycConfig: os.getGlobalKycConfig.handler(async ({ context }) => {
      await adminGuard.assert(context, 'regulatory-overview', 'view');
      return compliance.getGlobalKycConfig();
    }),

    setGlobalKycConfig: os.setGlobalKycConfig.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(
        context,
        'regulatory-overview',
        'manage-global-kyc',
      );
      return mapErrors({ CONFLICT: GlobalKycConfigVersionConflictError }, () =>
        compliance.setGlobalKycConfig(input, userId, { ip, userAgent }),
      );
    }),

    getPlayerKyc: os.getPlayerKyc.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'compliance', 'view');
      return kyc.getForPlayer(input.userId);
    }),

    getMyKyc: os.getMyKyc.handler(({ context }) =>
      kyc.getForPlayer(getUserId(context)).then(toPlayerSummaryView),
    ),

    submitKyc: os.submitKyc.handler(({ input, context }) => {
      return kyc.submit(getUserId(context), input, context.clientMeta);
    }),

    streamKycStatus: os.streamKycStatus.handler(({ signal, context }) => {
      return createKycStatusStream(realtime, getUserId(context), signal);
    }),

    kycWebhook: os.kycWebhook.handler(async ({ context }) => {
      const rawBody = context.rawBody;
      if (
        rawBody === undefined ||
        !(await webhookVerifier.verify(rawBody, context.request.headers))
      ) {
        throw new ORPCError('UNAUTHORIZED', { message: 'Invalid KYC webhook signature' });
      }
      const decision = kycAdapter.parseWebhook?.(rawBody, context.request.headers);
      if (decision) {
        const idempotencyKey = `kyc-decision-sync:${createHash('sha256').update(rawBody).digest('hex')}`;
        const receivedAt = new Date().toISOString();
        await jobQueue.enqueue(
          kycDecisionSyncQueue,
          {
            referenceId: decision.referenceId,
            status: decision.status,
            tier: decision.tier,
            receivedAt,
          },
          {
            idempotencyKey,
            orderingKey: decision.referenceId,
            attempts: 5,
            backoff: { type: 'exponential', delayMs: 1_000 },
          },
        );
      }
      return { ok: true as const };
    }),

    requestKycResubmission: os.requestKycResubmission.handler(async ({ input, context }) => {
      const caller = await adminGuard.assert(context, 'compliance', 'override-limit');
      return mapErrors(
        { NOT_FOUND: PlayerNotFoundError, CONFLICT: KycVerificationInProgressError },
        () => kyc.requestResubmission(input.userId, input.tier, input.reason, caller.userId),
      );
    }),

    overrideKycStatus: os.overrideKycStatus.handler(async ({ input, context }) => {
      const caller = await adminGuard.assert(context, 'compliance', 'override-limit');
      assertDirectKycDecision(input.status, refuseDirectKycApproval);
      if (requireApprovalForDirectKycOverride) {
        await adminGuard.assert(context, 'kyc-override-approval', 'approve');
      }
      return mapErrors({ NOT_FOUND: PlayerNotFoundError }, () =>
        kyc.overrideStatus(input.userId, input.tier, input.status, input.reason, caller.userId),
      );
    }),

    bulkApproveKyc: os.bulkApproveKyc.handler(async ({ input, context }) => {
      const caller = await adminGuard.assert(context, 'compliance', 'override-limit');
      assertDirectKycDecision('approved', refuseDirectKycApproval);
      if (requireApprovalForDirectKycOverride) {
        await adminGuard.assert(context, 'kyc-override-approval', 'approve');
      }
      return bulkApproveWithAudit(kyc, audit, input, caller.userId);
    }),

    setPlayerLimit: os.setPlayerLimit.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'compliance', 'manage-rg');
      return mapErrors(
        {
          BAD_REQUEST: UnpriceableLimitCurrencyError,
          CONFLICT: [
            LimitRaiseNotAllowedError,
            LimitOrderingViolationError,
            LimitTwinCurrencyError,
          ],
        },
        () => rg.setPlayerLimit(input.userId, input, userId, 'admin', { ip, userAgent }),
      );
    }),

    activateCoolingOff: os.activateCoolingOff.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'compliance', 'manage-rg');
      return mapErrors({ CONFLICT: ActiveExclusionError }, () =>
        rg.activateCoolingOff(input.userId, input, userId, 'admin', { ip, userAgent }),
      );
    }),

    activateSelfExclusion: os.activateSelfExclusion.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'compliance', 'manage-rg');
      return mapErrors({ CONFLICT: ActiveExclusionError }, () =>
        rg.activateSelfExclusion(input.userId, input, userId, 'admin', { ip, userAgent }),
      );
    }),

    liftSelfExclusion: os.liftSelfExclusion.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'compliance', 'manage-rg');
      return mapErrors(
        {
          NOT_FOUND: ExclusionNotFoundError,
          CONFLICT: [PermanentExclusionLiftError, ExclusionPeriodNotElapsedError],
        },
        () => rg.liftSelfExclusion(input.userId, input, userId, { ip, userAgent }),
      );
    }),

    liftCoolingOff: os.liftCoolingOff.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'compliance', 'manage-rg');
      return mapErrors(
        { NOT_FOUND: ExclusionNotFoundError, CONFLICT: CoolingOffLiftDisabledError },
        () => rg.liftCoolingOff(input.userId, input, userId, { ip, userAgent }),
      );
    }),

    getRgSection: os.getRgSection.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'compliance', 'view');
      return rgSelfService.getSection(input.userId);
    }),

    listRgFlags: os.listRgFlags.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'compliance', 'view');
      return rgMonitoring.listFlags(input);
    }),

    getMyRgSection: os.getMyRgSection.handler(({ context }) =>
      rgSelfService.getSection(getUserId(context, RG_SELF_PROTECTION)),
    ),

    confirmPendingLimitChange: os.confirmPendingLimitChange.handler(({ input, context }) =>
      mapErrors(
        {
          BAD_REQUEST: UnpriceableLimitCurrencyError,
          NOT_FOUND: [LimitNotFoundError, NoPendingLimitChangeError],
          FORBIDDEN: LimitOwnershipError,
          CONFLICT: [
            CooldownNotElapsedError,
            LimitChangeExpiredError,
            RgLimitCurrencyUnresolvedError,
          ],
        },
        () => rgSelfService.confirmPendingChange(input.id, getUserId(context), context.clientMeta),
      ),
    ),

    cancelPendingLimitChange: os.cancelPendingLimitChange.handler(({ input, context }) =>
      mapErrors({ NOT_FOUND: LimitNotFoundError, FORBIDDEN: LimitOwnershipError }, () =>
        rgSelfService.cancelPendingChange(
          input.id,
          getUserId(context, RG_SELF_PROTECTION),
          context.clientMeta,
        ),
      ),
    ),

    requestCoolingOff: os.requestCoolingOff.handler(({ input, context }) =>
      mapErrors({ CONFLICT: ActiveExclusionError }, () =>
        rgSelfService.requestCoolingOff(
          getUserId(context, RG_SELF_PROTECTION),
          input,
          context.clientMeta,
        ),
      ),
    ),

    requestSelfExclusion: os.requestSelfExclusion.handler(({ input, context }) =>
      mapErrors({ CONFLICT: ActiveExclusionError }, () =>
        rgSelfService.requestSelfExclusion(
          getUserId(context, RG_SELF_PROTECTION),
          input,
          context.clientMeta,
        ),
      ),
    ),
  });
}
