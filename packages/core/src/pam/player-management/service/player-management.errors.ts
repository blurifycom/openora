import type { AccountManagerIneligibleReason } from '@openora/core/contracts';

import { makeNotFoundError } from '@openora/core/server';

export const PlayerNotFoundError = makeNotFoundError('Player');

export class AccountManagerIneligibleError extends Error {
  readonly data: { reason: AccountManagerIneligibleReason };

  constructor(reason: AccountManagerIneligibleReason) {
    super(`The user cannot be an account manager: ${reason}`);
    this.name = 'AccountManagerIneligibleError';
    this.data = { reason };
  }
}
