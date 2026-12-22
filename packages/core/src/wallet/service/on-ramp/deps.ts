import type {
  User,
  ClientMeta,
  OnRampAdapter,
  AuditWritePort,
  PlayEligibilityPort,
  GeoCheckCommands,
  RateLimiterAdapter,
  RateLimitKey,
  CacheAdapter,
} from '@openora/core/contracts';
import { createLogger, type DrizzleService } from '@openora/core/server';
import type { WalletDeps } from '../shared/deps.js';

export const onRampLogger = createLogger('wallet-on-ramp');

export type OnRampPurchase = {
  userId: User['id'];
  meta: ClientMeta;
  fiatCurrency: string;
  fiatAmount: string;
  currency: string;
  network: string;
};

export type OnRampDeps = {
  drizzle: DrizzleService;
  wallet: WalletDeps;
  adapter: OnRampAdapter;
  audit: AuditWritePort;
  playEligibility: PlayEligibilityPort;
  geoCheck: GeoCheckCommands;
  limiter?: RateLimiterAdapter<RateLimitKey>;
  cache?: CacheAdapter;
};

export function createOnRampDeps(deps: {
  drizzle: DrizzleService;
  wallet: WalletDeps;
  adapter: OnRampAdapter;
  audit: AuditWritePort;
  playEligibility: PlayEligibilityPort;
  geoCheck: GeoCheckCommands;
  limiter?: RateLimiterAdapter<RateLimitKey>;
  cache?: CacheAdapter;
}): OnRampDeps {
  return {
    drizzle: deps.drizzle,
    wallet: deps.wallet,
    adapter: deps.adapter,
    audit: deps.audit,
    playEligibility: deps.playEligibility,
    geoCheck: deps.geoCheck,
    limiter: deps.limiter,
    cache: deps.cache,
  };
}

export const assetKey = (currency: string, network: string) =>
  `${currency.toUpperCase()}:${network.toUpperCase()}`;
