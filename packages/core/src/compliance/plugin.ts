import {
  EVENT_BUS,
  DRIZZLE,
  ADMIN_GUARD,
  createLogger,
  retryUntilDone,
  projectionHeartbeatArmed,
  projectionHeartbeatEveryMs,
  type CoreTokenCatalog,
  type DrizzleTx,
  type Plugin,
  type TypedContainer,
} from '@openora/core/server';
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
import { createGeoDeps, type GeoDeps } from './service/shared/geo-deps.js';
import { createGeoCheckCommands } from './service/geo-check/create-geo-check-commands.js';
import { createGameGeoCheckPort } from './service/game-geo/create-game-geo-check-port.js';
import { createGameGeoRuleCommands } from './service/game-geo-sync/create-game-geo-rule-commands.js';
import { resolveKycRequirement } from './service/kyc-config/resolve-kyc-requirement.js';
import { rgFlagsQueue } from './service/queue/rg-flags-queue.js';
import { kycQueue } from './service/queue/kyc-queue.js';
import { type ComplianceQueueDeps } from './service/queue/deps.js';
import { toRgPlayerState } from './service/rg-standing/to-rg-player-state.js';
import { createKycDeps, type KycDeps } from './service/kyc/deps.js';
import { getKycStanding } from './service/kyc/get-kyc-standing.js';
import {
  assertEnhancedKycRequestable,
  requestEnhancedKyc,
} from './service/kyc-staff/request-enhanced-kyc.js';
import { reverifyOnDeposit } from './service/kyc-staff/reverify-on-deposit.js';
import { syncKycDecision } from './service/kyc-decision/sync-kyc-decision.js';
import { applyKycExemption } from './service/kyc-staff/apply-kyc-exemption.js';
import { enhancedKycRefusalCode } from './service/shared/shared.errors.js';
import { createRgDeps, type RgDeps } from './service/rg-limit/deps.js';
import { getActiveExclusions } from './service/rg-exclusion/get-active-exclusions.js';
import { expireLapsedCoolingOffs } from './service/rg-exclusion/expire-lapsed-cooling-offs.js';
import { backfillRgLimits } from './service/rg-projection/backfill-rg-limits.js';
import { readSnapshots } from './service/rg-projection/read-snapshots.js';
import { rgLimitsPage } from './service/rg-projection/rg-limits-page.js';
import {
  republishRgLimits,
  republishSessionLimit,
  stopSessionLimitClock,
  requestRgLimitsRepair,
} from './service/rg-projection/republish-rg-limits.js';
import { createRgLimitsPublisher } from './service/rg-projection/create-rg-limits-publisher.js';
import { expireStaleLimitChanges } from './service/rg-limit-change/expire-stale-limit-changes.js';
import { createRgSelfDeps, type RgSelfDeps } from './service/rg-self-service/deps.js';
import {
  RG_EVAL_TRIGGERS,
  SPORTSBOOK_RG_EVAL_TOPICS,
  type RgEvalTrigger,
} from './service/rg-monitoring/rg-eval-triggers.js';
import { createRgMonitorDeps, type RgMonitorDeps } from './service/rg-monitoring/deps.js';
import { evaluateUser } from './service/rg-monitoring/evaluate-user.js';
import { sweepRgFlags } from './service/rg-monitoring/sweep-rg-flags.js';
import { createComplianceRouter, kycStatusChannel } from './router/index.js';
import { HmacKycWebhookVerifier } from './adapters/hmac-kyc-webhook-verifier.js';
import { KycWithdrawalGate } from './adapters/kyc-withdrawal-gate.js';
import { RgStandingReaderService } from './adapters/rg-standing-reader.service.js';

const logger = createLogger('compliance');

const makeComplianceService = (c: TypedContainer<CoreTokenCatalog>) =>
  createGeoDeps(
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
    ctx.provide(GEO_CHECK_COMMANDS, (c) => createGeoCheckCommands(makeComplianceService(c)));
    ctx.provide(GAME_GEO_CHECK, (c) => createGameGeoCheckPort(makeComplianceService(c)));
    ctx.provide(GAME_GEO_RULE_COMMANDS, (c) => createGameGeoRuleCommands(makeComplianceService(c)));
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

    let kycRef: KycDeps | null = null;
    let complianceRef: GeoDeps | null = null;
    let rgRef: RgDeps | null = null;
    let selfServiceRef: RgSelfDeps | null = null;
    let monitorRef: RgMonitorDeps | null = null;
    let healRecentLimitsRef: (() => Promise<number>) | null = null;
    let rgLimitsOwner: ((userIds: readonly string[]) => Promise<string[]>) | null = null;
    let sessionLimitOwner: ((userId: string) => Promise<void>) | null = null;
    let limitsHeartbeatRef: (() => Promise<void>) | null = null;
    const monitoring = (c: TypedContainer<CoreTokenCatalog>) =>
      (monitorRef ??= createRgMonitorDeps({
        drizzle: c.get(DRIZZLE),
        directory: c.has(ADMIN_USER_DIRECTORY) ? c.get(ADMIN_USER_DIRECTORY) : null,
        ledger: c.get(RG_LIMIT_LEDGER),
      }));
    const rgService = (c: TypedContainer<CoreTokenCatalog>) =>
      (rgRef ??= createRgDeps({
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
      const publisher = createRgLimitsPublisher(c.get(RG_LIMIT_LEDGER), events);
      return {
        signInsEnded: (tx, userId) =>
          stopSessionLimitClock(tx as DrizzleTx, publisher, events, userId),
      };
    });
    ctx.provide(RG_EXCLUSION_READER, (c) => ({
      getExclusionState: async (userId, tx) => {
        const { selfExclusion, coolingOff } = await getActiveExclusions(rgService(c), userId, tx);
        return { isSelfExcluded: selfExclusion !== null, isCoolingOff: coolingOff !== null };
      },
    }));
    const kycVerification = (c: TypedContainer<CoreTokenCatalog>) =>
      (kycRef ??= createKycDeps({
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
        const standing = userId ? await getKycStanding(kyc, userId) : null;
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
      const queues = { drizzle: c.get(DRIZZLE) } satisfies ComplianceQueueDeps;
      return (input) => rgFlagsQueue(queues, input);
    });

    ctx.mcp.tool(kycQueueTool, (c) => {
      const queues = { drizzle: c.get(DRIZZLE) } satisfies ComplianceQueueDeps;
      return (input) => kycQueue(queues, input);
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
            await assertEnhancedKycRequestable(kyc, userId);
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
          const { changed } = await requestEnhancedKyc(kyc, {
            userId,
            reason,
            actorId: runActorAdminId(actor),
          }).catch((err: unknown) => {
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
      await reverifyOnDeposit(kycRef, parsed.data.userId);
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
          await evaluateUser(monitorRef, payload.userId, payload.trigger);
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
          await expireLapsedCoolingOffs(rgRef);
        }
        if (selfServiceRef) {
          await expireStaleLimitChanges(selfServiceRef);
        }
        if (monitorRef) {
          await sweepRgFlags(monitorRef);
        }
      },
    });
    ctx.jobs.worker({
      queue: KYC_DECISION_SYNC_QUEUE,
      schema: KycDecisionSyncJobSchema,
      handler: async ({ payload }) => {
        if (kycRef) {
          await syncKycDecision(
            kycRef,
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
        const { required, reason } = await resolveKycRequirement(
          complianceRef,
          payload.countryCode,
        );
        if (required || (reason !== 'global_disabled' && reason !== 'country_exempt')) {
          return;
        }
        await applyKycExemption(kycRef, payload.userId, {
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
      const rgSelfService = createRgSelfDeps({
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
        const publisher = createRgLimitsPublisher(c.get(RG_LIMIT_LEDGER), c.get(EVENT_BUS));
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
