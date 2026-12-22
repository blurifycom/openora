import { makeConflictError, createDomainError, makeNotFoundError } from '@openora/core/server';

export const DefaultBannerCannotBeScheduledError = makeConflictError(
  'DefaultBannerCannotBeScheduledError',
  'Set a different placement default before scheduling this configuration',
  { reason: 'defaultConfiguration' },
);

export const BannerScheduleExtensionError = createDomainError<[]>(
  'BannerScheduleExtensionError',
  () => 'The new end must not be later than the current schedule end',
  { reason: 'scheduleExtension' },
);

export const BannerScheduleNotFoundError = makeNotFoundError('BannerSchedule');

export const BannerScheduleInvalidRangeError = createDomainError<[reason: string]>(
  'BannerScheduleInvalidRangeError',
  (reason) => `Invalid banner schedule range: ${reason}`,
);

export const BannerScheduleExpiredError = makeConflictError(
  'BannerScheduleExpiredError',
  'An expired banner schedule cannot be resumed',
);

export type BannerScheduleOverlapData = { startsAt: string; endsAt: string };

export class BannerScheduleOverlapError extends Error {
  readonly data: BannerScheduleOverlapData;

  constructor(startsAt: Date | string, endsAt: Date | string) {
    const startsAtIso = startsAt instanceof Date ? startsAt.toISOString() : startsAt;
    const endsAtIso = endsAt instanceof Date ? endsAt.toISOString() : endsAt;
    super(`This placement already has a schedule for ${startsAtIso} - ${endsAtIso}`);
    this.name = 'BannerScheduleOverlapError';
    this.data = { startsAt: startsAtIso, endsAt: endsAtIso };
  }
}
