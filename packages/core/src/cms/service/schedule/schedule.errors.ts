import { makeConflictError, createDomainError, makeNotFoundError } from '@openora/core/server';

export const DefaultBannerCannotBeScheduledError = makeConflictError(
  { name: 'DefaultBannerCannotBeScheduledError', code: 'CONFLICT' },
  'Set a different placement default before scheduling this configuration',
  { reason: 'defaultConfiguration' },
);

export const BannerScheduleExtensionError = createDomainError<[]>(
  { name: 'BannerScheduleExtensionError', code: 'BAD_REQUEST' },
  () => 'The new end must not be later than the current schedule end',
  { reason: 'scheduleExtension' },
);

export const BannerScheduleNotFoundError = makeNotFoundError('BannerSchedule', 'NOT_FOUND');

export const BannerScheduleInvalidRangeError = createDomainError<[reason: string]>(
  { name: 'BannerScheduleInvalidRangeError', code: 'BAD_REQUEST' },
  (reason) => `Invalid banner schedule range: ${reason}`,
);

export const BannerScheduleExpiredError = makeConflictError(
  { name: 'BannerScheduleExpiredError', code: 'CONFLICT' },
  'An expired banner schedule cannot be resumed',
);

export const BannerScheduleOverlapError = createDomainError<
  [startsAt: Date, endsAt: Date],
  { startsAt: string; endsAt: string }
>(
  { name: 'BannerScheduleOverlapError', code: 'CONFLICT' },
  (startsAt, endsAt) =>
    `This placement already has a schedule for ${startsAt.toISOString()} - ${endsAt.toISOString()}`,
  (startsAt, endsAt) => ({ startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() }),
);
