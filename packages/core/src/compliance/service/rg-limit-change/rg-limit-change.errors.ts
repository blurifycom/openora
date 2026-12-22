import type { RgLimitErrorReason } from '@openora/core/contracts';
import { makeConflictError, makeNotFoundError } from '@openora/core/server';

export const NoPendingLimitChangeError = makeNotFoundError('PendingLimitChange');

export const CooldownNotElapsedError = makeConflictError(
  'CooldownNotElapsedError',
  'The cool-down on this limit change has not elapsed yet',
  { reason: 'cooldown_not_elapsed' satisfies RgLimitErrorReason },
);

export const LimitChangeExpiredError = makeConflictError(
  'LimitChangeExpiredError',
  'This limit change was not confirmed in time and has lapsed',
  { reason: 'limit_change_expired' satisfies RgLimitErrorReason },
);
