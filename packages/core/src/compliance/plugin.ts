import {
  ADDRESS_BLOCKLIST,
  EXCHANGE_RATE_READER,
  GAME_GEO_CHECK,
  GAME_GEO_RULE_COMMANDS,
  GEO_CHECK_COMMANDS,
  KYC_ADAPTER,
  KYC_WEBHOOK_VERIFIER,
  KYC_WITHDRAWAL_POLICY,
  LOGIN_ENFORCEMENT,
  RG_EXCLUSION_READER,
  RG_LIMITS_SOURCE,
  RG_LIMIT_LEDGER,
  RG_STANDING_READER,
  SESSION_LIMIT_CLOCK,
  WALLET_READER,
  createCell,
} from '@openora/core/contracts';
import type { CoreTokenCatalog, Plugin } from '@openora/core/server';
import { createComplianceRouter } from './router/index.js';
import { createGameGeoRuleCommands } from './service/game-geo-sync/create-game-geo-rule-commands.js';
import { createGameGeoCheckPort } from './service/game-geo/create-game-geo-check-port.js';
import { createGeoCheckCommands } from './service/geo-check/create-geo-check-commands.js';
import { wireAgentActions, wireAgentTools } from './wiring/agent.js';
import { geoDepsOf } from './wiring/geo.js';
import {
  assertWithdrawalGateIsReal,
  kycWebhookVerifierOf,
  kycWithdrawalGateOf,
  wireKycEvents,
  wireKycJobs,
} from './wiring/kyc.js';
import {
  backfillRgLimitsAtBoot,
  rgExclusionReaderOf,
  rgLimitsSourceOf,
  scheduleRgLimitsHeartbeat,
  sessionLimitClockOf,
  wireRgLimitEvents,
  wireRgLimitJobs,
} from './wiring/rg-limits.js';
import {
  rgStandingReaderOf,
  scheduleRgMonitor,
  wireRgEvalEvents,
  wireRgMonitoringJobs,
} from './wiring/rg-monitoring.js';
import { complianceRouterDepsOf, complianceRuntimeOf } from './wiring/router.js';
import type { ComplianceRuntime } from './wiring/shared.js';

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
    const runtime = createCell<ComplianceRuntime | null>(null);

    ctx.provide(GEO_CHECK_COMMANDS, (c) => createGeoCheckCommands(geoDepsOf(c)));
    ctx.provide(GAME_GEO_CHECK, (c) => createGameGeoCheckPort(geoDepsOf(c)));
    ctx.provide(GAME_GEO_RULE_COMMANDS, (c) => createGameGeoRuleCommands(geoDepsOf(c)));
    ctx.provide(KYC_WITHDRAWAL_POLICY, kycWithdrawalGateOf);
    ctx.provide(KYC_WEBHOOK_VERIFIER, kycWebhookVerifierOf);
    ctx.provide(RG_STANDING_READER, rgStandingReaderOf);
    ctx.provide(RG_EXCLUSION_READER, rgExclusionReaderOf);
    ctx.provideSealed(RG_LIMITS_SOURCE, (c) => rgLimitsSourceOf(c, runtime.get));
    ctx.provideSealed(SESSION_LIMIT_CLOCK, sessionLimitClockOf);

    wireAgentTools(ctx);
    wireAgentActions(ctx);
    wireRgLimitEvents(ctx, runtime.get);
    wireKycEvents(ctx, runtime.get);
    wireRgEvalEvents(ctx, runtime.get);
    wireRgMonitoringJobs(ctx, runtime.get);
    wireRgLimitJobs(ctx, runtime.get);
    wireKycJobs(ctx, runtime.get);

    ctx.routers.add('compliance', (c, options) => {
      assertWithdrawalGateIsReal(c, c.get(KYC_ADAPTER));
      const ownsLimits = options?.mounted !== false;
      const started = complianceRuntimeOf(c, { ownsLimits });
      runtime.set(started);
      if (ownsLimits) {
        backfillRgLimitsAtBoot(c);
        scheduleRgMonitor(started.jobQueue);
        scheduleRgLimitsHeartbeat(c, started.jobQueue);
      }
      return createComplianceRouter(complianceRouterDepsOf(c, started));
    });
  },
} as const satisfies Plugin<CoreTokenCatalog>;
