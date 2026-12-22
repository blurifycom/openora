import { createDomainError } from '@openora/core/server';

export const GameFavoriteLimitReachedError = createDomainError<[limit: number]>(
  'GameFavoriteLimitReachedError',
  (limit) => `A player may favorite at most ${limit} games`,
);
