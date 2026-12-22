import { makeConflictError, createDomainError } from '@openora/core/server';

export const GameSlugTakenError = makeConflictError(
  'GameSlugTakenError',
  'A game with this slug already exists',
);

export const GameAggregatorNotMappedError = createDomainError<
  [providerId: string, aggregator: string]
>(
  'GameAggregatorNotMappedError',
  (providerId, aggregator) => `Provider ${providerId} has no mapping for aggregator ${aggregator}`,
);

export const GameThumbnailHostNotAllowedError = createDomainError<[host: string]>(
  'GameThumbnailHostNotAllowedError',
  (host) => `Custom thumbnail URL rejected: host not allowed: ${host}`,
);

export const GameGeoFiltersUnavailableError = createDomainError<[]>(
  'GameGeoFiltersUnavailableError',
  () => 'geo filters are unavailable: the compliance module is not loaded',
);

export const GameNotPendingReviewError = makeConflictError(
  'GameNotPendingReviewError',
  'Only a pending game can be reviewed',
);

export class ScopeChangedDuringLockError extends Error {}
