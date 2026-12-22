import {
  EVENT_BUS,
  DRIZZLE,
  ADMIN_GUARD,
  createLogger,
  retryUntilDone,
  projectionHeartbeatArmed,
  projectionHeartbeatEveryMs,
} from '@openora/core/server';
import type { CoreTokenCatalog, DrizzleTx, Plugin, TypedContainer } from '@openora/core/server';
import * as z from 'zod';
import {
  MINUTE_MS,
  ADDRESS_BLOCKLIST,
  ADMIN_USER_DIRECTORY,
  AUDIT_WRITER,
  CACHE,
  EXCHANGE_RATE_READER,
  GEO_IP_ADAPTER,
  GEO_CHECK_COMMANDS,
  GAME_GEO_CHECK,
  GAME_GEO_RULE_COMMANDS,
  JOB_QUEUE,
  KYC_ADAPTER,
  IDENTITY_READER,
  IGAMING_CONFIG,
  MIRROR_TARGET_POLICY,
  KYC_STATUS_WRITER,
  KYC_VENDOR_STATUSES,
  KYC_WEBHOOK_VERIFIER,
  KYC_WITHDRAWAL_POLICY,
  KycTierSchema,
  LOGIN_ENFORCEMENT,
  MAIL_DISPATCH,
  McpToolError,
  PLATFORM_CONFIG,
  PLAY_ELIGIBILITY,
  RATE_LIMITER,
  REALTIME_TRANSPORT,
  RG_EXCLUSION_READER,
  RG_LIMIT_LEDGER,
  RG_LIMITS_SOURCE,
  SESSION_LIMIT_CLOCK,
  WALLET_READER,
  RG_STANDING_READER,
  UuidSchema,
  defaultResponsibleGamingConfig,
  domainEventSchemas,
  queue,
  resolveExchangeRatePivot,
  resolveWalletCurrencies,
  runActorAdminId,
  userIdOfPlayer,
  type JobQueueAdapter,
  type RealtimeTransport,
} from '@openora/core/contracts';
import {
  kycQueueTool,
  kycStatusTool,
  requestEnhancedKycAction,
  rgFlagsQueueTool,
  rgPlayerStateTool,
} from './contract/index.js';
import { ComplianceService } from './service/compliance.service.js';
import { ComplianceQueuesService } from './service/compliance-queues.service.js';
import { toRgPlayerState } from './service/rg-player-state.service.js';
import {
  KycResubmissionAlreadyRequestedError,
  KycVerificationService,
  PlayerNotFoundError,
} from './service/kyc.service.js';
import { KycVerificationInProgressError } from './service/shared/shared.errors.js';
import { RgService } from './service/rg.service.js';
import {
  backfillRgLimits,
  readSnapshots,
  RgLimitsPublisher,
  rgLimitsPage,
  republishRgLimits,
  republishSessionLimit,
  stopSessionLimitClock,
  requestRgLimitsRepair,
} from './service/rg-limits-publisher.service.js';
import { RgSelfServiceService } from './service/rg-self-service.service.js';
import {
  RgMonitoringService,
  RG_EVAL_TRIGGERS,
  SPORTSBOOK_RG_EVAL_TOPICS,
  type RgEvalTrigger,
} from './service/rg-monitoring.service.js';
import { createComplianceRouter, kycStatusChannel } from './router/index.js';
import { HmacKycWebhookVerifier } from './adapters/hmac-kyc-webhook-verifier.js';
import { KycWithdrawalGate } from './adapters/kyc-withdrawal-gate.js';
import { RgStandingReaderService } from './adapters/rg-standing-reader.service.js';

const logger = createLogger('compliance');

const makeComplianceService = (c: TypedContainer<CoreTokenCatalog>) =>
  new ComplianceService(
    c.get(DRIZZLE),
    c.get(EVENT_BUS),
    c.has(GEO_IP_ADAPTER) ? c.get(GEO_IP_ADAPTER) : null,
    c.get(AUDIT_WRITER),
    c.has(IGAMING_CONFIG) ? c.get(IGAMING_CONFIG) : null,
    c.get(CACHE),
    c.has(MIRROR_TARGET_POLICY) ? c.get(MIRROR_TARGET_POLICY) : null,
    c.has(ADDRESS_BLOCKLIST) ? c.get(ADDRESS_BLOCKLIST) : null,
  );

function backfillRgLimitsAtBoot(c: TypedContainer<CoreTokenCatalog>) {
  const ledger = c.get(RG_LIMIT_LEDGER);
  const db = c.get(DRIZZLE).db;
  const abort = new AbortController();
  c.onDispose(() => abort.abort());
  const events = c.get(EVENT_BUS);
  void retryUntilDone(() => backfillRgLimits(db, ledger, { signal: abort.signal, events }), {
    signal: abort.signal,
    onFailure: (err, retryInMs) =>
      logger.error({ err, retryInMs }, 'compliance: rg limits boot backfill failed, retrying'),
  }).then((written) => {
    if (written) {
      logger.info({ written }, 'compliance: rg limits backfilled into the ledger at boot');
    }
  });
}

const RECENT_LIMIT_CHANGE_MS = 10 * MINUTE_MS;

const RG_EVAL_QUEUE = queue('rg-eval');
const RG_MONITOR_QUEUE = queue('rg-monitor');
const RG_LIMITS_HEARTBEAT_QUEUE = queue('compliance-ledger-heartbeat');
const KYC_DECISION_SYNC_QUEUE = queue('kyc-decision-sync');
const KYC_EXEMPTION_QUEUE = queue('kyc-exemption');

const RgEvalJobSchema = z.object({
  userId: UuidSchema,
  trigger: z.enum(RG_EVAL_TRIGGERS),
});
const RgMonitorJobSchema = z.object({});
const KycDecisionSyncJobSchema = z.object({
  referenceId: z.string().min(1),
  status: z.enum(KYC_VENDOR_STATUSES),
  tier: KycTierSchema.optional(),
  receivedAt: z.iso.datetime(),
});
const KycExemptionJobSchema = z.object({
  userId: UuidSchema,
  countryCode: z.string().length(2).nullable(),
});

function enhancedKycRefusalCode(err: unknown) {
  if (err instanceof PlayerNotFoundError) {
    return 'player_not_found';
  }
  if (err instanceof KycResubmissionAlreadyRequestedError) {
    return 'already_requested';
  }
  if (err instanceof KycVerificationInProgressError) {
    return 'verification_in_progress';
  }
  throw err;
}

export default {
  id: 'compliance',
  dependsOn: ['player-management', 'identity', 'audit'],
  requiresPorts: [LOGIN_ENFORCEMENT, RG_LIMIT_LEDGER, WALLET_READER, EXCHANGE_RATE_READER],
  optionalPorts: [
    {
      port: ADDRESS_BLOCKLIST,
      without: 'no address is refused by the blocklist; the country rules decide alone',
    },
  ],
  register(ctx) {
    ctx.provide(GEO_CHECK_COMMANDS, makeComplianceService);
    ctx.provide(GAME_GEO_CHECK, makeComplianceService);
    ctx.provide(GAME_GEO_RULE_COMMANDS, makeComplianceService);
    ctx.provide(
      KYC_WITHDRAWAL_POLICY,
      (c) =>
        new KycWithdrawalGate(c.get(DRIZZLE), c.get(EXCHANGE_RATE_READER), c.get(WALLET_READER)),
    );
    ctx.provide(
      RG_STANDING_READER,
      (c) =>
        new RgStandingReaderService({
          drizzle: c.get(DRIZZLE),
          eligibility: c.get(PLAY_ELIGIBILITY),
          rates: c.get(EXCHANGE_RATE_READER),
          walletReader: c.get(WALLET_READER),
          pivotCurrency: resolveExchangeRatePivot(
            c.has(PLATFORM_CONFIG) ? c.get(PLATFORM_CONFIG).exchangeRate : undefined,
          ),
        }),
    );
    ctx.provide(KYC_WEBHOOK_VERIFIER, (c) => {
      const cfg = c.has(PLATFORM_CONFIG) ? c.get(PLATFORM_CONFIG) : undefined;
      const envName = cfg?.kyc?.webhookSecretEnv ?? 'KYC_WEBHOOK_SECRET';
      const webhookSecret = z
        .string()
        .min(1)
        .optional()
        .parse(process.env[envName] || undefined);
      return new HmacKycWebhookVerifier(webhookSecret, c.get(CACHE));
    });

    let kycRef: KycVerificationService | null = null;
    let complianceRef: ComplianceService | null = null;
    let rgRef: RgService | null = null;
    let selfServiceRef: RgSelfServiceService | null = null;
    let monitorRef: RgMonitoringService | null = null;
    let healRecentLimitsRef: (() => Promise<number>) | null = null;
    let rgLimitsOwner: ((userIds: readonly string[]) => Promise<string[]>) | null = null;
    let sessionLimitOwner: ((userId: string) => Promise<void>) | null = null;
    let limitsHeartbeatRef: (() => Promise<void>) | null = null;
    const monitoring = (c: TypedContainer<CoreTokenCatalog>) =>
      (monitorRef ??= new RgMonitoringService({
        drizzle: c.get(DRIZZLE),
        directory: c.has(ADMIN_USER_DIRECTORY) ? c.get(ADMIN_USER_DIRECTORY) : null,
        ledger: c.get(RG_LIMIT_LEDGER),
      }));
    const rgService = (c: TypedContainer<CoreTokenCatalog>) =>
      (rgRef ??= new RgService({
        drizzle: c.get(DRIZZLE),
        events: c.get(EVENT_BUS),
        loginEnforcement: c.get(LOGIN_ENFORCEMENT),
        identityReader: c.get(IDENTITY_READER),
        mailDispatch: c.has(MAIL_DISPATCH) ? c.get(MAIL_DISPATCH) : null,
        audit: c.has(AUDIT_WRITER) ? c.get(AUDIT_WRITER) : null,
        rates: c.get(EXCHANGE_RATE_READER),
        pivotCurrency: resolveExchangeRatePivot(
          c.has(PLATFORM_CONFIG) ? c.get(PLATFORM_CONFIG).exchangeRate : undefined,
        ),
        walletCurrencies: resolveWalletCurrencies(
          c.has(PLATFORM_CONFIG) ? c.get(PLATFORM_CONFIG).wallet : undefined,
        ),
        limitsLedger: c.get(RG_LIMIT_LEDGER),
        staffCanLiftCoolingOff: c.has(PLATFORM_CONFIG)
          ? c.get(PLATFORM_CONFIG).responsibleGambling.staffCanLiftCoolingOff
          : undefined,
        selfExclusionReactivationDelayHours: c.has(PLATFORM_CONFIG)
          ? c.get(PLATFORM_CONFIG).responsibleGambling.selfExclusionReactivationDelayHours
          : undefined,
      }));
    ctx.provideSealed(RG_LIMITS_SOURCE, (c) => ({
      page: (after, limit) => rgLimitsPage(c.get(DRIZZLE).db, after, limit),
      snapshots: (userIds) => readSnapshots(c.get(DRIZZLE).db, userIds),
      repair: (userIds) =>
        rgLimitsOwner
          ? rgLimitsOwner(userIds)
          : requestRgLimitsRepair(c.get(DRIZZLE).db, c.get(EVENT_BUS), userIds),
    }));
    ctx.provideSealed(SESSION_LIMIT_CLOCK, (c) => {
      const events = c.get(EVENT_BUS);
      const publisher = new RgLimitsPublisher(c.get(RG_LIMIT_LEDGER), events);
      return {
        signInsEnded: (tx, userId) =>
          stopSessionLimitClock(tx as DrizzleTx, publisher, events, userId),
      };
    });
    ctx.provide(RG_EXCLUSION_READER, (c) => ({
      getExclusionState: async (userId, tx) => {
        const { selfExclusion, coolingOff } = await rgService(c).getActiveExclusions(userId, tx);
        return { isSelfExcluded: selfExclusion !== null, isCoolingOff: coolingOff !== null };
      },
    }));
    const kycVerification = (c: TypedContainer<CoreTokenCatalog>) =>
      (kycRef ??= new KycVerificationService({
        drizzle: c.get(DRIZZLE),
        events: c.get(EVENT_BUS),
        audit: c.get(AUDIT_WRITER),
        kycAdapter: c.get(KYC_ADAPTER),
        statusWriter: c.get(KYC_STATUS_WRITER),
        identityReader: c.get(IDENTITY_READER),
        platformConfig: c.has(PLATFORM_CONFIG) ? c.get(PLATFORM_CONFIG) : undefined,
        exchangeRateReader: c.has(EXCHANGE_RATE_READER) ? c.get(EXCHANGE_RATE_READER) : undefined,
        walletReader: c.get(WALLET_READER),
      }));
    let jobQueueRef: JobQueueAdapter | null = null;
    let realtimeTransport: RealtimeTransport | null = null;

    ctx.mcp.tool(kycStatusTool, (c) => {
      const identity = c.get(IDENTITY_READER);
      if (!identity.getUserIdByPlayerId) {
        logger.warn(
          'the bound IDENTITY_READER has no getUserIdByPlayerId - kyc.status and request_enhanced_kyc will answer internal_error',
        );
      }
      const kyc = kycVerification(c);
      return async ({ playerId }) => {
        const userId = await userIdOfPlayer(identity, playerId);
        const standing = userId ? await kyc.getKycStanding(userId) : null;
        if (!standing) {
          throw new McpToolError('player_not_found');
        }
        return { playerId, ...standing };
      };
    });

    ctx.mcp.tool(rgPlayerStateTool, (c) => {
      const identity = c.get(IDENTITY_READER);
      return async ({ playerId, windowDays }) => {
        const standing = c.get(RG_STANDING_READER);
        const userId = await userIdOfPlayer(identity, playerId);
        const state = userId ? await standing.getStanding(userId, { windowDays }) : null;
        if (!state) {
          throw new McpToolError('player_not_found');
        }
        return toRgPlayerState(playerId, state);
      };
    });

    ctx.mcp.tool(rgFlagsQueueTool, (c) => {
      const queues = new ComplianceQueuesService(c.get(DRIZZLE));
      return (input) => queues.rgFlagsQueue(input);
    });

    ctx.mcp.tool(kycQueueTool, (c) => {
      const queues = new ComplianceQueuesService(c.get(DRIZZLE));
      return (input) => queues.kycQueue(input);
    });

    ctx.actions.register(requestEnhancedKycAction, (c) => {
      const identity = c.get(IDENTITY_READER);
      const kyc = kycVerification(c);
      return {
        precondition: async ({ playerId }) => {
          const userId = await userIdOfPlayer(identity, playerId);
          if (!userId) {
            return { ok: false, code: 'player_not_found' };
          }
          try {
            await kyc.assertEnhancedKycRequestable(userId);
          } catch (err) {
            return { ok: false, code: enhancedKycRefusalCode(err) };
          }
          return { ok: true };
        },
        execute: async ({ playerId, reason }, _proposalId, actor) => {
          const userId = await userIdOfPlayer(identity, playerId);
          if (!userId) {
            throw new McpToolError('player_not_found');
          }
          const { changed } = await kyc
            .requestEnhancedKyc({ userId, reason, actorId: runActorAdminId(actor) })
            .catch((err: unknown) => {
              throw new McpToolError(enhancedKycRefusalCode(err));
            });
          return { outcome: changed ? 'applied' : 'already_applied' };
        },
      };
    });

    ctx.events.on('compliance.rg_limits.repair_requested', async (payload) => {
      const parsed = domainEventSchemas['compliance.rg_limits.repair_requested'].safeParse(payload);
      if (!parsed.success) {
        return;
      }
      if (!rgLimitsOwner) {
        throw new Error('compliance: a limits repair arrived before its router was built');
      }
      const failed = await rgLimitsOwner(parsed.data.userIds);
      if (failed.length > 0) {
        logger.error(
          { failed: failed.length, requested: parsed.data.userIds.length },
          'compliance: limits repair left players unpublished until reconciliation requests it again',
        );
      }
    });

    ctx.events.on('identity.authentication.succeeded', async (payload) => {
      const parsed = domainEventSchemas['identity.authentication.succeeded'].safeParse(payload);
      if (parsed.success && sessionLimitOwner) {
        await sessionLimitOwner(parsed.data.userId);
      }
    });

    ctx.events.on('compliance.kyc.updated', (payload, envelope) => {
      const parsed = domainEventSchemas['compliance.kyc.updated'].safeParse(payload);
      if (!parsed.success || !realtimeTransport || !envelope || parsed.data.tier !== 'basic') {
        return;
      }
      return realtimeTransport.publish(kycStatusChannel(parsed.data.userId), {
        eventId: envelope.eventId,
        status: parsed.data.status,
        tier: parsed.data.tier,
      });
    });

    const requireJobQueue = (): JobQueueAdapter => {
      if (!jobQueueRef) {
        throw new Error('compliance job queue not bound yet');
      }
      return jobQueueRef;
    };

    ctx.events.on('wallet.deposit.completed', async (payload) => {
      const parsed = domainEventSchemas['wallet.deposit.completed'].safeParse(payload);
      if (!parsed.success) {
        return;
      }
      if (!kycRef) {
        throw new Error('re-KYC deposit hook - kyc service not constructed');
      }
      await kycRef.handleDeposit(parsed.data.userId);
    });

    ctx.events.on('identity.user.registered', async (payload) => {
      const parsed = domainEventSchemas['identity.user.registered'].safeParse(payload);
      if (!parsed.success) {
        return;
      }
      await requireJobQueue().enqueue(
        KYC_EXEMPTION_QUEUE,
        { userId: parsed.data.userId, countryCode: parsed.data.countryCode ?? null },
        {
          idempotencyKey: `kyc-exemption:${parsed.data.userId}`,
          orderingKey: parsed.data.userId,
          attempts: 10,
          backoff: { type: 'exponential', delayMs: 1_000 },
        },
      );
    });

    const enqueueEval = (userId: string, trigger: RgEvalTrigger, idempotencyKey?: string) =>
      requireJobQueue().enqueue(
        RG_EVAL_QUEUE,
        { userId, trigger },
        { orderingKey: userId, ...(idempotencyKey ? { idempotencyKey } : {}) },
      );

    ctx.events.on('wallet.deposit.completed', async (payload) => {
      const parsed = domainEventSchemas['wallet.deposit.completed'].safeParse(payload);
      if (parsed.success) {
        await enqueueEval(parsed.data.userId, 'wallet.deposit.completed');
      }
    });
    ctx.events.on('gaming.round.ended', async (payload) => {
      const parsed = domainEventSchemas['gaming.round.ended'].safeParse(payload);
      if (parsed.success) {
        await enqueueEval(parsed.data.userId, 'gaming.round.ended');
      }
    });
    ctx.events.on('rg.exclusion.login_blocked', async (payload) => {
      const parsed = domainEventSchemas['rg.exclusion.login_blocked'].safeParse(payload);
      if (parsed.success) {
        await enqueueEval(parsed.data.userId, 'rg.exclusion.login_blocked');
      }
    });
    ctx.events.on('rg.limit.set', async (payload) => {
      const parsed = domainEventSchemas['rg.limit.set'].safeParse(payload);
      if (parsed.success) {
        await enqueueEval(parsed.data.userId, 'rg.limit.set');
      }
    });
    for (const topic of SPORTSBOOK_RG_EVAL_TOPICS) {
      ctx.events.on(topic, async (payload, envelope) => {
        const parsed = domainEventSchemas[topic].safeParse(payload);
        if (parsed.success) {
          await enqueueEval(parsed.data.userId, topic, envelope && `rg-eval:${envelope.eventId}`);
        }
      });
    }

    ctx.jobs.worker({
      queue: RG_EVAL_QUEUE,
      schema: RgEvalJobSchema,
      options: { serializeByOrderingKey: true },
      handler: async ({ payload }) => {
        if (monitorRef) {
          await monitorRef.evaluateUser(payload.userId, payload.trigger);
        }
      },
    });
    ctx.jobs.worker({
      queue: RG_LIMITS_HEARTBEAT_QUEUE,
      schema: RgMonitorJobSchema,
      handler: async () => {
        if (!limitsHeartbeatRef) {
          throw new Error('compliance: the limits heartbeat ran before its router was built');
        }
        await limitsHeartbeatRef();
      },
    });
    ctx.jobs.worker({
      queue: RG_MONITOR_QUEUE,
      schema: RgMonitorJobSchema,
      handler: async () => {
        if (healRecentLimitsRef) {
          try {
            await healRecentLimitsRef();
          } catch (err) {
            logger.error({ err }, 'compliance: rg limits heal failed');
          }
        }
        if (rgRef) {
          await rgRef.expireLapsedCoolingOffs();
        }
        if (selfServiceRef) {
          await selfServiceRef.expireStaleLimitChanges();
        }
        if (monitorRef) {
          await monitorRef.sweep();
        }
      },
    });
    ctx.jobs.worker({
      queue: KYC_DECISION_SYNC_QUEUE,
      schema: KycDecisionSyncJobSchema,
      handler: async ({ payload }) => {
        if (kycRef) {
          await kycRef.syncDecision(
            payload.referenceId,
            payload.status,
            new Date(payload.receivedAt),
            payload.tier,
          );
        }
      },
    });
    ctx.jobs.worker({
      queue: KYC_EXEMPTION_QUEUE,
      schema: KycExemptionJobSchema,
      options: { serializeByOrderingKey: true },
      handler: async ({ payload }) => {
        if (!complianceRef || !kycRef) {
          throw new Error('compliance services are not initialized');
        }
        const { required, reason } = await complianceRef.resolveKycRequirement(payload.countryCode);
        if (required || (reason !== 'global_disabled' && reason !== 'country_exempt')) {
          return;
        }
        await kycRef.applyExemption(payload.userId, {
          countryCode: payload.countryCode,
          reason,
        });
      },
    });

    ctx.routers.add('compliance', (c, options) => {
      realtimeTransport = c.get(REALTIME_TRANSPORT);
      const platformConfig = c.has(PLATFORM_CONFIG) ? c.get(PLATFORM_CONFIG) : undefined;
      const kycAdapter = c.get(KYC_ADAPTER);
      if (platformConfig?.kyc?.gateWithdrawals && kycAdapter.autoApproves) {
        const msg =
          'kyc.gateWithdrawals is enabled but the bound KYC_ADAPTER auto-approves (MockKycAdapter). Bind a real provider or the withdrawal gate is a no-op.';
        if (process.env['NODE_ENV'] === 'production') {
          throw new Error(msg);
        }
        logger.warn(msg);
      }
      limitsHeartbeatRef = () => c.get(RG_LIMIT_LEDGER).heartbeat();
      const kyc = kycVerification(c);
      const compliance = makeComplianceService(c);
      complianceRef = compliance;

      const rg = rgService(c);
      const rgMonitoring = monitoring(c);
      const rgSelfService = new RgSelfServiceService({
        drizzle: c.get(DRIZZLE),
        events: c.get(EVENT_BUS),
        rg,
        monitoring: rgMonitoring,
        identityReader: c.get(IDENTITY_READER),
        config: platformConfig?.responsibleGambling ?? defaultResponsibleGamingConfig,
        rates: c.get(EXCHANGE_RATE_READER),
      });
      selfServiceRef = rgSelfService;

      jobQueueRef = c.get(JOB_QUEUE);
      if (options?.mounted !== false) {
        const publisher = new RgLimitsPublisher(c.get(RG_LIMIT_LEDGER), c.get(EVENT_BUS));
        rgLimitsOwner = (userIds) => republishRgLimits(c.get(DRIZZLE).db, publisher, userIds);
        sessionLimitOwner = (userId) =>
          c.get(DRIZZLE).db.transaction((tx) => republishSessionLimit(tx, publisher, userId));
        backfillRgLimitsAtBoot(c);
        healRecentLimitsRef = () =>
          backfillRgLimits(c.get(DRIZZLE).db, c.get(RG_LIMIT_LEDGER), {
            changedSince: new Date(Date.now() - RECENT_LIMIT_CHANGE_MS),
            events: c.get(EVENT_BUS),
          });
        void jobQueueRef
          .schedule(RG_MONITOR_QUEUE, 'rg-monitor', {}, { everyMs: MINUTE_MS })
          .catch((err) => logger.error({ err }, 'rg-monitor schedule failed'));
        if (projectionHeartbeatArmed(c.get(RG_LIMIT_LEDGER).remote)) {
          void c
            .get(RG_LIMIT_LEDGER)
            .heartbeat()
            .catch((err) => logger.error({ err }, 'compliance: limits boot heartbeat failed'));
          void jobQueueRef
            .schedule(
              RG_LIMITS_HEARTBEAT_QUEUE,
              'compliance-ledger-heartbeat',
              {},
              { everyMs: projectionHeartbeatEveryMs() },
            )
            .catch((err) => logger.error({ err }, 'compliance: limits heartbeat schedule failed'));
        }
      }

      return createComplianceRouter({
        compliance,
        adminGuard: c.get(ADMIN_GUARD),
        audit: c.get(AUDIT_WRITER),
        kyc,
        kycAdapter,
        webhookVerifier: c.get(KYC_WEBHOOK_VERIFIER),
        jobQueue: jobQueueRef,
        kycDecisionSyncQueue: KYC_DECISION_SYNC_QUEUE,
        limiter: c.get(RATE_LIMITER),
        realtime: realtimeTransport,
        rg,
        rgMonitoring,
        rgSelfService,
        requireApprovalForDirectKycOverride:
          platformConfig?.kyc?.requireApprovalForDirectOverride ?? false,
      });
    });
  },
} as const satisfies Plugin<CoreTokenCatalog>;
