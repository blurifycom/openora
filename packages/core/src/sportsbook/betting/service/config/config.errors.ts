import { createDomainError, makeNotFoundError } from '@openora/core/server';

export const SportsbookConfigInvalidError = createDomainError<[]>(
  'SportsbookConfigInvalidError',
  () => 'Enabling sportsbook needs at least one currency',
  { reason: 'currency_required' },
);

export const SportsbookConfigNotFoundError = makeNotFoundError('SportsbookConfig');
