import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  queue,
  type JobQueueAdapter,
  type ScheduledJobObserver,
  type ScheduledJobSchedule,
} from '@openora/core/contracts';
import { createTestRedis, redisUrlForWorker, type TestRedis } from '@openora/core/testing';
import { createBullMqJobQueue } from '../bullmq-job-queue.js';

type Event =
  | { hook: 'onScheduled'; schedule: ScheduledJobSchedule }
  | { hook: 'onStart'; schedule: ScheduledJobSchedule }
  | { hook: 'onSuccess'; handle: string; durationMs: number }
  | { hook: 'onFailure'; handle: string; error: Error; durationMs: number };

const payloadSchema = { parse: (data: unknown) => data };

function waitFor(predicate: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (predicate()) {
        resolve();
      } else if (Date.now() > deadline) {
        reject(new Error('condition not met in time'));
      } else {
        setTimeout(tick, 25);
      }
    };
    tick();
  });
}

describe('BullMqJobQueue scheduled job observer', () => {
  let redis: TestRedis;
  let jobs: JobQueueAdapter;
  let events: Event[];
  let observer: ScheduledJobObserver;
  let name: ReturnType<typeof queue>;

  beforeEach(async () => {
    redis = await createTestRedis();
    events = [];
    name = queue(`observer-${randomUUID().slice(0, 8)}`);
    observer = {
      onScheduled: (schedule) => {
        events.push({ hook: 'onScheduled', schedule });
      },
      onStart: (schedule) => {
        events.push({ hook: 'onStart', schedule });
        return `handle-${schedule.scheduleId}`;
      },
      onSuccess: (handle, durationMs) => {
        events.push({ hook: 'onSuccess', handle: String(handle), durationMs });
      },
      onFailure: (handle, error, durationMs) => {
        events.push({ hook: 'onFailure', handle: String(handle), error, durationMs });
      },
    };
    jobs = createBullMqJobQueue(redisUrlForWorker(), () => observer);
  });

  afterEach(async () => {
    await jobs.close();
    await redis.flush();
    await redis.quit();
  });

  it('reports registration, start and success of a scheduled job', async () => {
    let runs = 0;
    jobs.registerWorker({
      queue: name,
      schema: payloadSchema,
      handler: () => {
        runs += 1;
      },
    });

    await jobs.schedule(name, 'sweep', {}, { everyMs: 200 });
    await waitFor(() => events.some((e) => e.hook === 'onSuccess'));
    await jobs.unschedule(name, 'sweep');

    const expected: ScheduledJobSchedule = { scheduleId: 'sweep', queue: name, everyMs: 200 };
    expect(events[0]).toEqual({ hook: 'onScheduled', schedule: expected });
    const start = events.find((e) => e.hook === 'onStart');
    expect(start).toEqual({ hook: 'onStart', schedule: expected });
    const success = events.find((e) => e.hook === 'onSuccess');
    expect(success).toMatchObject({ hook: 'onSuccess', handle: 'handle-sweep' });
    expect(runs).toBeGreaterThan(0);
  });

  it('carries cron and timezone to the observer', async () => {
    jobs.registerWorker({ queue: name, schema: payloadSchema, handler: () => undefined });

    await jobs.schedule(name, 'nightly', {}, { cron: '0 3 * * *', timezone: 'Europe/Warsaw' });
    await jobs.unschedule(name, 'nightly');

    expect(events).toEqual([
      {
        hook: 'onScheduled',
        schedule: {
          scheduleId: 'nightly',
          queue: name,
          cron: '0 3 * * *',
          timezone: 'Europe/Warsaw',
        },
      },
    ]);
  });

  it('reports start then failure when a scheduled job throws', async () => {
    jobs.registerWorker({
      queue: name,
      schema: payloadSchema,
      handler: () => {
        throw new Error('sweep failed');
      },
    });

    await jobs.schedule(name, 'sweep', {}, { everyMs: 200 });
    await waitFor(() => events.some((e) => e.hook === 'onFailure'));
    await jobs.unschedule(name, 'sweep');

    const hooks = events.map((e) => e.hook);
    expect(hooks.indexOf('onStart')).toBeLessThan(hooks.indexOf('onFailure'));
    const failure = events.find((e) => e.hook === 'onFailure');
    expect(failure).toMatchObject({ handle: 'handle-sweep' });
    expect(failure?.hook === 'onFailure' && failure.error.message).toBe('sweep failed');
  });

  it('runs the job to completion when the observer throws on every hook', async () => {
    const throwing = (): never => {
      throw new Error('observer down');
    };
    observer = {
      onScheduled: throwing,
      onStart: throwing,
      onSuccess: throwing,
      onFailure: throwing,
    };
    let runs = 0;
    jobs.registerWorker({
      queue: name,
      schema: payloadSchema,
      handler: () => {
        runs += 1;
      },
    });

    await jobs.schedule(name, 'sweep', {}, { everyMs: 200 });
    await waitFor(() => runs >= 2);
    await jobs.unschedule(name, 'sweep');

    expect(runs).toBeGreaterThanOrEqual(2);
  });

  it('does not observe an ad hoc enqueued job', async () => {
    let ran = false;
    jobs.registerWorker({
      queue: name,
      schema: payloadSchema,
      handler: () => {
        ran = true;
      },
    });

    await jobs.enqueue(name, {});
    await waitFor(() => ran);

    expect(events).toEqual([]);
  });
});

describe('BullMqJobQueue close', () => {
  it('keeps every job whose write was still in flight when the queue closed', async () => {
    const redis = await createTestRedis();
    const name = queue(`close-${randomUUID().slice(0, 8)}`);
    const closing = createBullMqJobQueue(redisUrlForWorker());
    const reopened = createBullMqJobQueue(redisUrlForWorker());
    try {
      const sent = Array.from({ length: 20 }, (_, index) => index);
      const writes = Promise.all(sent.map((index) => closing.enqueue(name, index)));
      await closing.close();
      await writes;

      const received: unknown[] = [];
      reopened.registerWorker({
        queue: name,
        schema: payloadSchema,
        handler: ({ payload }) => {
          received.push(payload);
        },
      });
      await waitFor(() => received.length === sent.length);

      expect(received).toEqual(sent);
    } finally {
      await reopened.close();
      await redis.flush();
      await redis.quit();
    }
  });
});
