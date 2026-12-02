import type {
  ScheduledJobHandle,
  ScheduledJobObserver,
  ScheduledJobSchedule,
} from '@openora/core/contracts';
import { createLogger } from './logger.js';

const logger = createLogger('scheduled-job-observer');

export const noopScheduledJobObserver: ScheduledJobObserver = {
  onScheduled: () => undefined,
  onStart: () => '',
  onSuccess: () => undefined,
  onFailure: () => undefined,
};

export type ObserverResolver = () => ScheduledJobObserver;

function guarded<T>(hook: string, schedule: ScheduledJobSchedule, call: () => T): T | undefined {
  try {
    return call();
  } catch (err) {
    logger.error(
      { hook, queue: schedule.queue, scheduleId: schedule.scheduleId, err },
      '[scheduled-job-observer] observer hook threw; the job is unaffected',
    );
    return undefined;
  }
}

function toError(thrown: unknown): Error {
  return thrown instanceof Error ? thrown : new Error(String(thrown));
}

export function notifyScheduled(resolve: ObserverResolver, schedule: ScheduledJobSchedule): void {
  guarded('onScheduled', schedule, () => resolve().onScheduled(schedule));
}

export async function runObserved<T>(
  resolve: ObserverResolver,
  schedule: ScheduledJobSchedule | undefined,
  execute: () => Promise<T>,
): Promise<T> {
  if (!schedule) {
    return execute();
  }
  const startedAt = performance.now();
  const handle: ScheduledJobHandle | undefined = guarded('onStart', schedule, () =>
    resolve().onStart(schedule),
  );
  try {
    const result = await execute();
    if (handle !== undefined) {
      const durationMs = performance.now() - startedAt;
      guarded('onSuccess', schedule, () => resolve().onSuccess(handle, durationMs));
    }
    return result;
  } catch (thrown) {
    if (handle !== undefined) {
      const durationMs = performance.now() - startedAt;
      guarded('onFailure', schedule, () =>
        resolve().onFailure(handle, toError(thrown), durationMs),
      );
    }
    throw thrown;
  }
}
