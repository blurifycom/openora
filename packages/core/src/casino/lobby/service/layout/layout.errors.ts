import { makeNotFoundError, createDomainError } from '@openora/core/server';

export const LobbySectionNotFoundError = makeNotFoundError('LobbySection');

export const LobbySectionFieldError = createDomainError<[message: string]>(
  'LobbySectionFieldError',
  (message) => message,
);

export const LobbyLayoutVersionConflictError = createDomainError<
  [expectedVersion: number, actualVersion: number]
>(
  'LobbyLayoutVersionConflictError',
  (expectedVersion, actualVersion) =>
    `Lobby layout version ${expectedVersion} is stale; current version is ${actualVersion}`,
);
