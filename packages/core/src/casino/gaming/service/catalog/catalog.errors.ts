import { makeConflictError, createDomainError } from '@openora/core/server';

export const GameSlugTakenError = makeConflictError(
  { name: 'GameSlugTakenError', code: 'CONFLICT' },
  'A game with this slug already exists',
);

export const GameAggregatorNotMappedError = createDomainError<
  [providerId: string, aggregator: string]
>(
  { name: 'GameAggregatorNotMappedError', code: 'CONFLICT' },
  (providerId, aggregator) => `Provider ${providerId} has no mapping for aggregator ${aggregator}`,
);

export const GameThumbnailHostNotAllowedError = createDomainError<[host: string]>(
  { name: 'GameThumbnailHostNotAllowedError', code: 'BAD_REQUEST' },
  (host) => `Custom thumbnail URL rejected: host not allowed: ${host}`,
);

export const GameGeoFiltersUnavailableError = createDomainError<[]>(
  { name: 'GameGeoFiltersUnavailableError', code: 'BAD_REQUEST' },
  () => 'geo filters are unavailable: the compliance module is not loaded',
);

export const GameNotPendingReviewError = makeConflictError(
  { name: 'GameNotPendingReviewError', code: 'CONFLICT' },
  'Only a pending game can be reviewed',
);

export class ScopeChangedDuringLockError extends Error {}
