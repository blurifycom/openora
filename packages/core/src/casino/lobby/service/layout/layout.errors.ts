import { makeNotFoundError, createDomainError } from '@openora/core/server';

export const LobbySectionNotFoundError = makeNotFoundError('LobbySection', 'NOT_FOUND');

export const LobbySectionFieldError = createDomainError<[message: string]>(
  { name: 'LobbySectionFieldError', code: 'BAD_REQUEST' },
  (message) => message,
);

export const LobbyLayoutVersionConflictError = createDomainError<
  [expectedVersion: number, actualVersion: number]
>(
  { name: 'LobbyLayoutVersionConflictError', code: 'CONFLICT' },
  (expectedVersion, actualVersion) =>
    `Lobby layout version ${expectedVersion} is stale; current version is ${actualVersion}`,
);
