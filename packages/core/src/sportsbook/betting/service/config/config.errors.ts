import { createDomainError, makeNotFoundError } from '@openora/core/server';

export const SportsbookConfigInvalidError = createDomainError<[]>(
  { name: 'SportsbookConfigInvalidError', code: 'BAD_REQUEST' },
  () => 'Enabling sportsbook needs at least one currency',
  { reason: 'currency_required' },
);

export const SportsbookConfigNotFoundError = makeNotFoundError('SportsbookConfig');
