import type { RgLimitErrorReason } from '@openora/core/contracts';
import { makeNotFoundError } from '@openora/core/server';

export const NoPendingLimitChangeError = makeNotFoundError('PendingLimitChange');

export type RgLimitChangeErrorData = { reason: RgLimitErrorReason };

export class CooldownNotElapsedError extends Error {
  readonly data: RgLimitChangeErrorData = { reason: 'cooldown_not_elapsed' };

  constructor() {
    super('The cool-down on this limit change has not elapsed yet');
    this.name = 'CooldownNotElapsedError';
  }
}

export class LimitChangeExpiredError extends Error {
  readonly data: RgLimitChangeErrorData = { reason: 'limit_change_expired' };

  constructor() {
    super('This limit change was not confirmed in time and has lapsed');
    this.name = 'LimitChangeExpiredError';
  }
}
