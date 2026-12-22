import type { AccountManagerIneligibleReason } from '@openora/core/contracts';
import { createDomainError, makeNotFoundError } from '@openora/core/server';

export const PlayerNotFoundError = makeNotFoundError('Player', 'NOT_FOUND');

export const AccountManagerIneligibleError = createDomainError<
  [reason: AccountManagerIneligibleReason],
  { reason: AccountManagerIneligibleReason }
>(
  { name: 'AccountManagerIneligibleError', code: 'UNPROCESSABLE_CONTENT' },
  (reason) => `The user cannot be an account manager: ${reason}`,
  (reason) => ({ reason }),
);
