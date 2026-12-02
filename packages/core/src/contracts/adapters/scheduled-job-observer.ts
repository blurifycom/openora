import type { QueueName } from './job-queue.js';
import { createToken, type Token } from './token.js';

export type ScheduledJobSchedule = {
  scheduleId: string;
  queue: QueueName;
  cron?: string;
  everyMs?: number;
  timezone?: string;
};

export type ScheduledJobHandle = string | number | object;

export type ScheduledJobObserver = {
  onScheduled(schedule: ScheduledJobSchedule): void;
  onStart(schedule: ScheduledJobSchedule): ScheduledJobHandle;
  onSuccess(handle: ScheduledJobHandle, durationMs: number): void;
  onFailure(handle: ScheduledJobHandle, error: Error, durationMs: number): void;
};

export const SCHEDULED_JOB_OBSERVER: Token<ScheduledJobObserver> =
  createToken<ScheduledJobObserver>('SCHEDULED_JOB_OBSERVER');
