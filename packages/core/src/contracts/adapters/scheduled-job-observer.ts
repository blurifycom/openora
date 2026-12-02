import type { QueueName, RepeatOptions } from './job-queue.js';
import { createToken, type Token } from './token.js';

export type ScheduledJobSchedule = RepeatOptions & {
  scheduleId: string;
  queue: QueueName;
};

export type ScheduledJobObserver<Handle = unknown> = {
  onScheduled(schedule: ScheduledJobSchedule): void | Promise<void>;
  onStart(schedule: ScheduledJobSchedule): Handle;
  onSuccess(handle: Handle, durationMs: number): void | Promise<void>;
  onFailure(handle: Handle, error: Error, durationMs: number): void | Promise<void>;
};

export const SCHEDULED_JOB_OBSERVER: Token<ScheduledJobObserver> =
  createToken<ScheduledJobObserver>('SCHEDULED_JOB_OBSERVER');
