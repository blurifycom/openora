import {
  AUDIT_WRITER,
  BONUS_FUND_LOCKS,
  GEO_CHECK_COMMANDS,
  IDENTITY_READER,
  PLATFORM_CONFIG,
  RATE_LIMITER,
  REALTIME_TRANSPORT,
  WALLET_COMMANDS,
  WALLET_READER,
  isTurnoverEnabled,
  resolveWalletTurnoverConfig,
} from '@openora/core/contracts';
import { ADMIN_GUARD, DRIZZLE, EVENT_BUS, optionalPort } from '@openora/core/server';
import type { GrantLifecycleDeps } from '../service/shared/deps.js';
import { offerDepsOf } from './offer.js';
import { bonusLogger, type BonusContainer } from './shared.js';

export function bonusRouterDepsOf(c: BonusContainer, lifecycle: GrantLifecycleDeps) {
  return {
    grants: { drizzle: c.get(DRIZZLE), identity: c.get(IDENTITY_READER) },
    funds: {
      drizzle: c.get(DRIZZLE),
      wallet: c.get(WALLET_READER),
      locks: c.get(BONUS_FUND_LOCKS),
    },
    offers: offerDepsOf(c),
    realtime: c.get(REALTIME_TRANSPORT),
    weights: { drizzle: c.get(DRIZZLE), audit: c.get(AUDIT_WRITER) },
    lifecycle,
    conversion: {
      drizzle: c.get(DRIZZLE),
      audit: c.get(AUDIT_WRITER),
      events: c.get(EVENT_BUS),
      wallet: () => optionalPort(c, WALLET_COMMANDS),
      turnoverOn: isTurnoverEnabled(
        resolveWalletTurnoverConfig(optionalPort(c, PLATFORM_CONFIG)?.wallet),
      ),
      logger: bonusLogger,
      identity: c.get(IDENTITY_READER),
    },
    adminGuard: c.get(ADMIN_GUARD),
    limiter: c.get(RATE_LIMITER),
    geoCheck: optionalPort(c, GEO_CHECK_COMMANDS),
  };
}
