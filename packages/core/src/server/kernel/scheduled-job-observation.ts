import type { ScheduledJobObserver, ScheduledJobSchedule } from '@openora/core/contracts';
import { createLogger } from './logger.js';

const logger = createLogger('scheduled-job-observer');

export const noopScheduledJobObserver: ScheduledJobObserver = {
  onScheduled: () => undefined,
  onStart: () => undefined,
  onSuccess: () => undefined,
  onFailure: () => undefined,
};

export type ObserverResolver = () => ScheduledJobObserver;

type Guarded<T> = { ok: true; value: T } | { ok: false };

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    'then' in value &&
    typeof value.then === 'function'
  );
}

function guarded<T>(hook: string, schedule: ScheduledJobSchedule, call: () => T): Guarded<T> {
  const report = (err: unknown) => {
    try {
      logger.error(
        { hook, queue: schedule.queue, scheduleId: schedule.scheduleId, err },
        '[scheduled-job-observer] observer hook failed; the job is unaffected',
      );
    } catch {
      return;
    }
  };
  try {
    const value = call();
    if (isThenable(value)) {
      Promise.resolve(value).catch(report);
    }
    return { ok: true, value };
  } catch (err) {
    report(err);
    return { ok: false };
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
  const start = guarded('onStart', schedule, () => resolve().onStart(schedule));
  try {
    const result = await execute();
    if (start.ok) {
      const durationMs = performance.now() - startedAt;
      guarded('onSuccess', schedule, () => resolve().onSuccess(start.value, durationMs));
    }
    return result;
  } catch (thrown) {
    if (start.ok) {
      const durationMs = performance.now() - startedAt;
      guarded('onFailure', schedule, () =>
        resolve().onFailure(start.value, toError(thrown), durationMs),
      );
    }
    throw thrown;
  }
}
