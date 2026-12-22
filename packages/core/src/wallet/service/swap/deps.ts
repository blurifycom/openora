import {
  MINUTE_MS,
  type SwapAdapter,
  type AuditWritePort,
  type PlatformConfig,
  type RateLimiterAdapter,
  type RateLimitKey,
  type BonusFundLockCommands,
  type User,
  makeRateLimitKey,
  RATE_LIMIT_KEYS,
} from '@openora/core/contracts';
import {
  createLogger,
  type DrizzleService,
  type EventBus,
  assertRateLimit,
} from '@openora/core/server';
import type { WalletTransaction } from '../../schema/index.js';
import type { WalletTurnoverDeps } from '../turnover/deps.js';

export const swapLogger = createLogger('wallet-swap');

const SWAP_RATE_LIMIT = { limit: 30, windowMs: MINUTE_MS };

export type SwapResult = {
  transactionId: WalletTransaction['id'];
  status: WalletTransaction['status'];
  toAmount: string | null;
};

export type SwapDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  adapter: SwapAdapter;
  audit: AuditWritePort;
  platformConfig?: PlatformConfig;
  limiter?: RateLimiterAdapter<RateLimitKey>;
  bonusFundLocks?: BonusFundLockCommands;
  turnover?: WalletTurnoverDeps;
};

export function createSwapDeps(deps: {
  drizzle: DrizzleService;
  events: EventBus;
  adapter: SwapAdapter;
  audit: AuditWritePort;
  platformConfig?: PlatformConfig;
  limiter?: RateLimiterAdapter<RateLimitKey>;
  bonusFundLocks?: BonusFundLockCommands;
  turnover?: WalletTurnoverDeps;
}): SwapDeps {
  return {
    drizzle: deps.drizzle,
    events: deps.events,
    adapter: deps.adapter,
    audit: deps.audit,
    platformConfig: deps.platformConfig,
    limiter: deps.limiter,
    bonusFundLocks: deps.bonusFundLocks,
    turnover: deps.turnover,
  };
}

export function rateLimitSwap(deps: SwapDeps, userId: User['id']) {
  return deps.limiter
    ? assertRateLimit(
        deps.limiter,
        makeRateLimitKey(RATE_LIMIT_KEYS.WALLET_MUTATION, userId),
        SWAP_RATE_LIMIT,
      )
    : Promise.resolve();
}
