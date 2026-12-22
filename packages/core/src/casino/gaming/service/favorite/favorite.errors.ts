import { createDomainError } from '@openora/core/server';

export const GameFavoriteLimitReachedError = createDomainError<[limit: number]>(
  { name: 'GameFavoriteLimitReachedError', code: 'CONFLICT' },
  (limit) => `A player may favorite at most ${limit} games`,
);
