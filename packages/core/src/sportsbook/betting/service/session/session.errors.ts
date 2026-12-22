import type { PlayRefusal } from '@openora/core/contracts';
import { createDomainError, makeNotFoundError } from '@openora/core/server';

export const SportsbookUnavailableError = createDomainError<[]>(
  { name: 'SportsbookUnavailableError', code: 'SERVICE_UNAVAILABLE' },
  () => 'Sportsbook is not available',
  { reason: 'unavailable' },
);

export const SportsbookCurrencyNotOfferedError = createDomainError<[currency: string]>(
  { name: 'SportsbookCurrencyNotOfferedError', code: 'BAD_REQUEST' },
  (currency) => `Sportsbook does not offer ${currency}`,
  { reason: 'currency_not_offered' },
);

export const SportsbookGeoRestrictedError = createDomainError<[]>(
  { name: 'SportsbookGeoRestrictedError', code: 'FORBIDDEN' },
  () => 'Sportsbook is not available in your country',
  { reason: 'geo_restricted' },
);

export class SportsbookPlayerBlockedError extends Error {
  readonly data: { reason: PlayRefusal };
  constructor(reason: PlayRefusal) {
    super(`Sportsbook play is blocked for this account: ${reason}`);
    this.name = 'SportsbookPlayerBlockedError';
    this.data = { reason };
  }
}

export const SportsbookProviderUnavailableError = createDomainError<[]>(
  { name: 'SportsbookProviderUnavailableError', code: 'SERVICE_UNAVAILABLE' },
  () => 'The sportsbook provider could not open a session',
  { reason: 'provider_unavailable' },
);

export const SportsbookSessionNotFoundError = makeNotFoundError('SportsbookSession');
