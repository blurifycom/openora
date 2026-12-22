import { createHash } from 'node:crypto';
import { ORPCError } from '@orpc/server';
import {
  AdminGuard,
  assertRateLimit,
  createEventStreamGenerator,
  getUserId,
  implementContract,
  mapErrors,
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
import { complianceContract, type KycStatusUpdate } from '../contract/index.js';
import {
  GameGeoRuleNotFoundError,
  GeoRuleGameNotFoundError,
} from '../service/game-geo/game-geo.errors.js';
import {
  GeoRuleProviderNotFoundError,
  ProviderGeoRuleNotFoundError,
} from '../service/provider-geo/provider-geo.errors.js';
import {
  CountryRuleConfirmationRequiredError,
  MirrorTargetNotApprovedError,
  CountryRuleVersionConflictError,
  LicensedJurisdictionBlacklistError,
} from '../service/country-rule/country-rule.errors.js';
import { GlobalKycConfigVersionConflictError } from '../service/kyc-config/kyc-config.errors.js';
import {
  LimitNotFoundError,
  LimitOwnershipError,
  KycVerificationInProgressError,
  PlayerNotFoundError,
} from '../service/shared/shared.errors.js';
import { visitorGeoCheck } from '../service/geo-check/visitor-geo-check.js';
import { addGeoRule } from '../service/geo-check/add-geo-rule.js';
import { listGeoRules } from '../service/geo-check/list-geo-rules.js';
import { upsertGameGeoRules } from '../service/game-geo/upsert-game-geo-rules.js';
import { deleteGameGeoRules } from '../service/game-geo/delete-game-geo-rules.js';
import { listGameGeoRules } from '../service/game-geo/list-game-geo-rules.js';
import { bulkRestrictGameGeoRules } from '../service/game-geo-bulk/bulk-restrict-game-geo-rules.js';
import { bulkUnrestrictGameGeoRules } from '../service/game-geo-bulk/bulk-unrestrict-game-geo-rules.js';
import { listGloballyBlockedCountries } from '../service/country-rule/list-globally-blocked-countries.js';
import { upsertProviderGeoRules } from '../service/provider-geo/upsert-provider-geo-rules.js';
import { deleteProviderGeoRules } from '../service/provider-geo/delete-provider-geo-rules.js';
import { listProviderGeoRules } from '../service/provider-geo/list-provider-geo-rules.js';
import { upsertCountryRule } from '../service/country-rule/upsert-country-rule.js';
import { listCountryRules } from '../service/country-rule/list-country-rules.js';
import { getGlobalKycConfig } from '../service/kyc-config/get-global-kyc-config.js';
import { setGlobalKycConfig } from '../service/kyc-config/set-global-kyc-config.js';
import { type GeoDeps } from '../service/shared/geo-deps.js';
import { toPlayerSummaryView } from '../service/kyc/to-player-summary-view.js';
import { getKycForPlayer } from '../service/kyc/get-kyc-standing.js';
import { requestKycResubmission } from '../service/kyc-staff/request-kyc-resubmission.js';
import { overrideKycStatus } from '../service/kyc-staff/override-kyc-status.js';
import { bulkApproveKyc } from '../service/kyc-staff/bulk-approve-kyc.js';
import { type KycDeps } from '../service/kyc/deps.js';
import {
  ExclusionNotFoundError,
  ActiveExclusionError,
  CoolingOffLiftDisabledError,
  PermanentExclusionLiftError,
  ExclusionPeriodNotElapsedError,
} from '../service/rg-exclusion/rg-exclusion.errors.js';
import {
  LimitRaiseNotAllowedError,
  LimitOrderingViolationError,
  RgLimitCurrencyUnresolvedError,
  LimitTwinCurrencyError,
  UnpriceableLimitCurrencyError,
} from '../service/rg-limit/rg-limit.errors.js';
import { setPlayerLimit } from '../service/rg-limit/set-player-limit.js';
import { activateCoolingOff } from '../service/rg-exclusion/activate-cooling-off.js';
import { activateSelfExclusion } from '../service/rg-exclusion/activate-self-exclusion.js';
import { liftSelfExclusion } from '../service/rg-exclusion/lift-self-exclusion.js';
import { liftCoolingOff } from '../service/rg-exclusion/lift-cooling-off.js';
import { type RgDeps } from '../service/rg-limit/deps.js';
import { listRgFlags } from '../service/rg-monitoring/list-rg-flags.js';
import { type RgMonitorDeps } from '../service/rg-monitoring/deps.js';
import {
  CooldownNotElapsedError,
  LimitChangeExpiredError,
  NoPendingLimitChangeError,
} from '../service/rg-limit-change/rg-limit-change.errors.js';
import { getMyLimits, getRgSection } from '../service/rg-self-service/get-rg-section.js';
import { upsertMyLimit } from '../service/rg-limit-change/upsert-my-limit.js';
import { requestLimitRemoval } from '../service/rg-limit-change/request-limit-removal.js';
import { confirmPendingChange } from '../service/rg-limit-change/confirm-pending-change.js';
import { cancelPendingChange } from '../service/rg-limit-change/cancel-pending-change.js';
import {
  requestCoolingOff,
  requestSelfExclusion,
} from '../service/rg-self-service/request-self-exclusion.js';
import { type RgSelfDeps } from '../service/rg-self-service/deps.js';
import { submitKyc } from './submit-kyc.js';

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
}: {
  requireApprovalForDirectKycOverride?: boolean;
  rg: RgDeps;
  rgMonitoring: RgMonitorDeps;
  rgSelfService: RgSelfDeps;
  compliance: GeoDeps;
  adminGuard: AdminGuard;
  audit: AuditWritePort;
  kyc: KycDeps;
  kycAdapter: KycAdapter;
  webhookVerifier: KycWebhookVerifier;
  jobQueue: JobQueueAdapter;
  kycDecisionSyncQueue: QueueName;
  limiter: RateLimiterAdapter<RateLimitKey>;
  realtime: RealtimeTransport;
}) {
  const os = implementContract(complianceContract);

  return os.router({
    getLimits: os.getLimits.handler(({ context }) =>
      getMyLimits(rgSelfService, getUserId(context, RG_SELF_PROTECTION)),
    ),

    upsertLimit: os.upsertLimit.handler(({ input, context }) => {
      return mapErrors(
        {
          BAD_REQUEST: UnpriceableLimitCurrencyError,
          CONFLICT: [LimitOrderingViolationError, RgLimitCurrencyUnresolvedError],
        },
        () =>
          upsertMyLimit(
            rgSelfService,
            getUserId(context, RG_SELF_PROTECTION),
            input,
            context.clientMeta,
          ),
      );
    }),

    deleteLimit: os.deleteLimit.handler(({ input, context }) => {
      return mapErrors({ NOT_FOUND: LimitNotFoundError, FORBIDDEN: LimitOwnershipError }, () =>
        requestLimitRemoval(rgSelfService, input.id, getUserId(context), context.clientMeta),
      );
    }),

    geoCheck: os.geoCheck.handler(async ({ context }) => {
      const { ip } = context.clientMeta;
      await assertRateLimit(
        limiter,
        makeRateLimitKey(RATE_LIMIT_KEYS.GEO_CHECK_IP, ip ?? 'unknown'),
        GEO_CHECK_RATE_LIMIT,
      );
      return visitorGeoCheck(compliance, ip ?? '127.0.0.1');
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
        () => addGeoRule(compliance, input, userId, { ip, userAgent }),
      );
    }),

    listGeoRules: os.listGeoRules.handler(async ({ context }) => {
      await adminGuard.assert(context, 'regulatory-overview', 'view');
      return listGeoRules(compliance);
    }),

    upsertGameGeoRules: os.upsertGameGeoRules.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(
        context,
        'compliance',
        'manage-geo',
      );
      return mapErrors({ NOT_FOUND: GeoRuleGameNotFoundError }, () =>
        upsertGameGeoRules(compliance, input, userId, { ip, userAgent }),
      );
    }),

    deleteGameGeoRules: os.deleteGameGeoRules.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(
        context,
        'compliance',
        'manage-geo',
      );
      return mapErrors({ NOT_FOUND: GameGeoRuleNotFoundError }, () =>
        deleteGameGeoRules(compliance, input, userId, { ip, userAgent }),
      );
    }),

    listGameGeoRules: os.listGameGeoRules.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'compliance', 'view');
      return listGameGeoRules(compliance, input);
    }),

    bulkRestrictGameGeoRules: os.bulkRestrictGameGeoRules.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(
        context,
        'compliance',
        'manage-geo',
      );
      return mapErrors({ BAD_REQUEST: GameBulkTooManyGamesError }, () =>
        bulkRestrictGameGeoRules(compliance, input, userId, { ip, userAgent }),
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
          bulkUnrestrictGameGeoRules(compliance, input, userId, { ip, userAgent }),
        );
      },
    ),

    getBlockedCountries: os.getBlockedCountries.handler(async ({ context }) => {
      await adminGuard.assert(context, 'compliance', 'view');
      return { countryCodes: await listGloballyBlockedCountries(compliance) };
    }),

    upsertProviderGeoRules: os.upsertProviderGeoRules.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(
        context,
        'compliance',
        'manage-geo',
      );
      return mapErrors({ NOT_FOUND: GeoRuleProviderNotFoundError }, () =>
        upsertProviderGeoRules(compliance, input, userId, { ip, userAgent }),
      );
    }),

    deleteProviderGeoRules: os.deleteProviderGeoRules.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(
        context,
        'compliance',
        'manage-geo',
      );
      return mapErrors({ NOT_FOUND: ProviderGeoRuleNotFoundError }, () =>
        deleteProviderGeoRules(compliance, input, userId, { ip, userAgent }),
      );
    }),

    listProviderGeoRules: os.listProviderGeoRules.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'compliance', 'view');
      return listProviderGeoRules(compliance, input);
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
        () => upsertCountryRule(compliance, input, userId, { ip, userAgent }),
      );
    }),

    listCountryRules: os.listCountryRules.handler(async ({ context }) => {
      await adminGuard.assert(context, 'regulatory-overview', 'view');
      return listCountryRules(compliance);
    }),

    getGlobalKycConfig: os.getGlobalKycConfig.handler(async ({ context }) => {
      await adminGuard.assert(context, 'regulatory-overview', 'view');
      return getGlobalKycConfig(compliance);
    }),

    setGlobalKycConfig: os.setGlobalKycConfig.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(
        context,
        'regulatory-overview',
        'manage-global-kyc',
      );
      return mapErrors({ CONFLICT: GlobalKycConfigVersionConflictError }, () =>
        setGlobalKycConfig(compliance, input, userId, { ip, userAgent }),
      );
    }),

    getPlayerKyc: os.getPlayerKyc.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'compliance', 'view');
      return getKycForPlayer(kyc, input.userId);
    }),

    getMyKyc: os.getMyKyc.handler(({ context }) =>
      getKycForPlayer(kyc, getUserId(context)).then(toPlayerSummaryView),
    ),

    submitKyc: os.submitKyc.handler(({ input, context }) => {
      return submitKyc(kyc, getUserId(context), input, context.clientMeta);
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
        () => requestKycResubmission(kyc, input.userId, input.tier, input.reason, caller.userId),
      );
    }),

    overrideKycStatus: os.overrideKycStatus.handler(async ({ input, context }) => {
      const caller = await adminGuard.assert(context, 'compliance', 'override-limit');
      if (requireApprovalForDirectKycOverride) {
        await adminGuard.assert(context, 'kyc-override-approval', 'approve');
      }
      return mapErrors({ NOT_FOUND: PlayerNotFoundError }, () =>
        overrideKycStatus(kyc, input.userId, input.tier, input.status, input.reason, caller.userId),
      );
    }),

    bulkApproveKyc: os.bulkApproveKyc.handler(async ({ input, context }) => {
      const caller = await adminGuard.assert(context, 'compliance', 'override-limit');
      if (requireApprovalForDirectKycOverride) {
        await adminGuard.assert(context, 'kyc-override-approval', 'approve');
      }
      const results = await bulkApproveKyc(
        kyc,
        input.userIds,
        input.tier,
        input.reason,
        caller.userId,
      );
      await audit.record({
        actorId: caller.userId,
        actorType: 'admin',
        action: 'compliance.kyc.bulk_approve',
        resourceType: 'compliance',
        resourceId: null,
        after: { tier: input.tier, reason: input.reason, results },
      });
      return { results };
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
        () => setPlayerLimit(rg, input.userId, input, userId, 'admin', { ip, userAgent }),
      );
    }),

    activateCoolingOff: os.activateCoolingOff.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'compliance', 'manage-rg');
      return mapErrors({ CONFLICT: ActiveExclusionError }, () =>
        activateCoolingOff(rg, input.userId, input, userId, 'admin', { ip, userAgent }),
      );
    }),

    activateSelfExclusion: os.activateSelfExclusion.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'compliance', 'manage-rg');
      return mapErrors({ CONFLICT: ActiveExclusionError }, () =>
        activateSelfExclusion(rg, input.userId, input, userId, 'admin', { ip, userAgent }),
      );
    }),

    liftSelfExclusion: os.liftSelfExclusion.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'compliance', 'manage-rg');
      return mapErrors(
        {
          NOT_FOUND: ExclusionNotFoundError,
          CONFLICT: [PermanentExclusionLiftError, ExclusionPeriodNotElapsedError],
        },
        () => liftSelfExclusion(rg, input.userId, input, userId, { ip, userAgent }),
      );
    }),

    liftCoolingOff: os.liftCoolingOff.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assert(context, 'compliance', 'manage-rg');
      return mapErrors(
        { NOT_FOUND: ExclusionNotFoundError, CONFLICT: CoolingOffLiftDisabledError },
        () => liftCoolingOff(rg, input.userId, input, userId, { ip, userAgent }),
      );
    }),

    getRgSection: os.getRgSection.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'compliance', 'view');
      return getRgSection(rgSelfService, input.userId);
    }),

    listRgFlags: os.listRgFlags.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'compliance', 'view');
      return listRgFlags(rgMonitoring, input);
    }),

    getMyRgSection: os.getMyRgSection.handler(({ context }) =>
      getRgSection(rgSelfService, getUserId(context, RG_SELF_PROTECTION)),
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
        () => confirmPendingChange(rgSelfService, input.id, getUserId(context), context.clientMeta),
      ),
    ),

    cancelPendingLimitChange: os.cancelPendingLimitChange.handler(({ input, context }) =>
      mapErrors({ NOT_FOUND: LimitNotFoundError, FORBIDDEN: LimitOwnershipError }, () =>
        cancelPendingChange(
          rgSelfService,
          input.id,
          getUserId(context, RG_SELF_PROTECTION),
          context.clientMeta,
        ),
      ),
    ),

    requestCoolingOff: os.requestCoolingOff.handler(({ input, context }) =>
      mapErrors({ CONFLICT: ActiveExclusionError }, () =>
        requestCoolingOff(
          rgSelfService,
          getUserId(context, RG_SELF_PROTECTION),
          input,
          context.clientMeta,
        ),
      ),
    ),

    requestSelfExclusion: os.requestSelfExclusion.handler(({ input, context }) =>
      mapErrors({ CONFLICT: ActiveExclusionError }, () =>
        requestSelfExclusion(
          rgSelfService,
          getUserId(context, RG_SELF_PROTECTION),
          input,
          context.clientMeta,
        ),
      ),
    ),
  });
}
