import { describe, expect, it } from 'vitest';
import {
  queue,
  type ScheduledJobObserver,
  type ScheduledJobSchedule,
} from '@openora/core/contracts';
import {
  noopScheduledJobObserver,
  notifyScheduled,
  runObserved,
} from '../scheduled-job-observation.js';

const schedule: ScheduledJobSchedule = {
  scheduleId: 'wallet-sweep-hourly',
  queue: queue('wallet-sweep'),
  cron: '0 * * * *',
  timezone: 'UTC',
};

type Call = { hook: string; args: unknown[] };

function recordingObserver(overrides: Partial<ScheduledJobObserver> = {}) {
  const calls: Call[] = [];
  const observer: ScheduledJobObserver = {
    onScheduled: (s) => {
      calls.push({ hook: 'onScheduled', args: [s] });
    },
    onStart: (s) => {
      calls.push({ hook: 'onStart', args: [s] });
      return 'check-in-1';
    },
    onSuccess: (handle, durationMs) => {
      calls.push({ hook: 'onSuccess', args: [handle, durationMs] });
    },
    onFailure: (handle, error, durationMs) => {
      calls.push({ hook: 'onFailure', args: [handle, error, durationMs] });
    },
    ...overrides,
  };
  return { observer, calls };
}

describe('runObserved', () => {
  it('reports start then success with the handle and a duration', async () => {
    const { observer, calls } = recordingObserver();

    const result = await runObserved(
      () => observer,
      schedule,
      async () => 'done',
    );

    expect(result).toBe('done');
    expect(calls.map((c) => c.hook)).toEqual(['onStart', 'onSuccess']);
    expect(calls[0]?.args).toEqual([schedule]);
    const [handle, durationMs] = calls[1]?.args ?? [];
    expect(handle).toBe('check-in-1');
    expect(durationMs).toBeGreaterThanOrEqual(0);
  });

  it('reports start then failure and rethrows the original error', async () => {
    const { observer, calls } = recordingObserver();
    const boom = new Error('sweep failed');

    await expect(
      runObserved(
        () => observer,
        schedule,
        async () => {
          throw boom;
        },
      ),
    ).rejects.toBe(boom);

    expect(calls.map((c) => c.hook)).toEqual(['onStart', 'onFailure']);
    expect(calls[1]?.args[0]).toBe('check-in-1');
    expect(calls[1]?.args[1]).toBe(boom);
  });

  it('wraps a non-Error rejection for the observer and rethrows it unchanged', async () => {
    const { observer, calls } = recordingObserver();

    await expect(
      runObserved(
        () => observer,
        schedule,
        async () => {
          throw 'plain string';
        },
      ),
    ).rejects.toBe('plain string');

    const reported = calls[1]?.args[1];
    expect(reported).toBeInstanceOf(Error);
    expect((reported as Error).message).toBe('plain string');
  });

  it('runs an ad hoc job without touching the observer', async () => {
    const { observer, calls } = recordingObserver();

    await runObserved(
      () => observer,
      undefined,
      async () => 'ok',
    );

    expect(calls).toEqual([]);
  });

  it('does not fail a successful job when every observer hook throws', async () => {
    const throwing = (): never => {
      throw new Error('observer down');
    };
    const observer: ScheduledJobObserver = {
      onScheduled: throwing,
      onStart: throwing,
      onSuccess: throwing,
      onFailure: throwing,
    };

    await expect(
      runObserved(
        () => observer,
        schedule,
        async () => 'done',
      ),
    ).resolves.toBe('done');
  });

  it('surfaces the job error, not the observer error, when both throw', async () => {
    const { observer } = recordingObserver({
      onFailure: () => {
        throw new Error('observer down');
      },
    });
    const jobError = new Error('job failed');

    await expect(
      runObserved(
        () => observer,
        schedule,
        async () => {
          throw jobError;
        },
      ),
    ).rejects.toBe(jobError);
  });

  it('skips the closing call when onStart threw, so a stale handle never reaches the observer', async () => {
    const { observer, calls } = recordingObserver({
      onStart: () => {
        throw new Error('observer down');
      },
    });

    await runObserved(
      () => observer,
      schedule,
      async () => undefined,
    );

    expect(calls).toEqual([]);
  });
});

describe('notifyScheduled', () => {
  it('passes the registered schedule to the observer', () => {
    const { observer, calls } = recordingObserver();

    notifyScheduled(() => observer, schedule);

    expect(calls).toEqual([{ hook: 'onScheduled', args: [schedule] }]);
  });

  it('swallows an observer that throws', () => {
    const { observer } = recordingObserver({
      onScheduled: () => {
        throw new Error('observer down');
      },
    });

    expect(() => notifyScheduled(() => observer, schedule)).not.toThrow();
  });
});

describe('noopScheduledJobObserver', () => {
  it('lets a scheduled job run and settle', async () => {
    await expect(
      runObserved(
        () => noopScheduledJobObserver,
        schedule,
        async () => 7,
      ),
    ).resolves.toBe(7);
  });
});
