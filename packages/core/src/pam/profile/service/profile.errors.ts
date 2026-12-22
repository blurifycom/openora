import { makeNotFoundError, createDomainError } from '@openora/core/server';

export const ProfileUserNotFoundError = makeNotFoundError('User');

export const UnsupportedDisplayCurrencyError = createDomainError<[currency: string]>(
  { name: 'UnsupportedDisplayCurrencyError', code: 'BAD_REQUEST' },
  (currency) => `Display currency not supported: ${currency}`,
);

export const PhoneCountryMismatchError = createDomainError<[country: string]>(
  { name: 'PhoneCountryMismatchError', code: 'BAD_REQUEST' },
  (country) => `Phone number does not match the calling code for country ${country}`,
  { reason: 'phone_country_mismatch' },
);

export const BioBlockedError = createDomainError<[]>(
  { name: 'BioBlockedError', code: 'BAD_REQUEST' },
  () => 'Bio contains prohibited language',
  { reason: 'prohibited_language', field: 'bio' },
);

export const UnderageDateOfBirthError = createDomainError<[minAge: number]>(
  { name: 'UnderageDateOfBirthError', code: 'BAD_REQUEST' },
  (minAge) => `Player must be at least ${minAge} years old`,
  { reason: 'underage', field: 'dateOfBirth' },
);

export const DateOfBirthLockedError = createDomainError<[]>(
  { name: 'DateOfBirthLockedError', code: 'BAD_REQUEST' },
  () => 'Date of birth cannot be changed once set',
  { reason: 'date_of_birth_locked', field: 'dateOfBirth' },
);

export const ProfileUpdateRefusedError = createDomainError<[reason: string], { reason: string }>(
  { name: 'ProfileUpdateRefusedError', code: 'CONFLICT' },
  (reason) => `Profile update refused: ${reason}`,
  (reason) => ({ reason }),
);
