import { makeNotFoundError, createDomainError } from '@openora/core/server';

export const ProfileUserNotFoundError = makeNotFoundError('User');

export const UnsupportedDisplayCurrencyError = createDomainError<[currency: string]>(
  'UnsupportedDisplayCurrencyError',
  (currency) => `Display currency not supported: ${currency}`,
);

export const PhoneCountryMismatchError = createDomainError<[country: string]>(
  'PhoneCountryMismatchError',
  (country) => `Phone number does not match the calling code for country ${country}`,
  { reason: 'phone_country_mismatch' },
);

export const BioBlockedError = createDomainError<[]>(
  'BioBlockedError',
  () => 'Bio contains prohibited language',
  { reason: 'prohibited_language', field: 'bio' },
);

export const UnderageDateOfBirthError = createDomainError<[minAge: number]>(
  'UnderageDateOfBirthError',
  (minAge) => `Player must be at least ${minAge} years old`,
  { reason: 'underage', field: 'dateOfBirth' },
);

export const DateOfBirthLockedError = createDomainError<[]>(
  'DateOfBirthLockedError',
  () => 'Date of birth cannot be changed once set',
  { reason: 'date_of_birth_locked', field: 'dateOfBirth' },
);

export class ProfileUpdateRefusedError extends Error {
  readonly data: { reason: string };

  constructor(reason: string) {
    super(`Profile update refused: ${reason}`);
    this.name = 'ProfileUpdateRefusedError';
    this.data = { reason };
  }
}
