import { type implementContract } from '@openora/core/server';
import type {
  GeoCheckCommands,
  RateLimitKey,
  RateLimiterAdapter,
  RealtimeTransport,
} from '@openora/core/contracts';
import type { bonusContract } from '../contract/index.js';
import type {
  GrantConversionDeps,
  GrantLifecycleDeps,
  GrantReaderDeps,
  OfferDeps,
  PlayerFundsDeps,
  WeightDeps,
} from '../service/shared/deps.js';

export type BonusRouterDeps = {
  grants: GrantReaderDeps;
  funds: PlayerFundsDeps;
  offers: OfferDeps;
  weights: WeightDeps;
  lifecycle: GrantLifecycleDeps;
  conversion: GrantConversionDeps;
  realtime: RealtimeTransport;
  limiter: RateLimiterAdapter<RateLimitKey>;
  geoCheck?: GeoCheckCommands;
};

export type BonusRouterOs = ReturnType<typeof implementContract<typeof bonusContract>>;
