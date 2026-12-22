import { createDomainError } from '@openora/core/server';

export const EmailChangeWithoutHistoryError = createDomainError<[]>(
  'EmailChangeWithoutHistoryError',
  () => 'The email change was refused after the address was swapped',
);
