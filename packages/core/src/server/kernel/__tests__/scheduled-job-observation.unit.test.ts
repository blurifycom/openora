import { describe, expect, it } from 'vitest';
import {
  queue,
  type ScheduledJobObserver,
  type ScheduledJobSchedule,
} from '@openora/core/contracts';
import { notifyScheduled, runObserved } from '../scheduled-job-observation.js';

const schedule: ScheduledJobSchedule = {
  scheduleId: 'wallet-sweep-hourly',
  queue: queue('wallet-sweep'),
  cron: '0 * * * *',
  timezone: 'UTC',
};

type Call = { hook: string; args: unknown[] };

function recordingObserver(overrides: Partial<ScheduledJobObserver<string>> = {}) {
  const calls: Call[] = [];
  const observer: ScheduledJobObserver<string> = {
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
    expect(reported).toMatchObject({ message: 'plain string' });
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

describe('async observer hooks', () => {
  async function collectUnhandled(run: () => Promise<void>): Promise<unknown[]> {
    const unhandled: unknown[] = [];
    const listener = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', listener);
    try {
      await run();
      await new Promise((resolve) => setTimeout(resolve, 20));
    } finally {
      process.off('unhandledRejection', listener);
    }
    return unhandled;
  }

  it('contains a rejecting async hook so the job settles and nothing goes unhandled', async () => {
    const rejecting = async (): Promise<void> => {
      throw new Error('check-in endpoint down');
    };
    const { observer } = recordingObserver({
      onScheduled: rejecting,
      onSuccess: rejecting,
      onFailure: rejecting,
    });
    const jobError = new Error('job failed');

    const unhandled = await collectUnhandled(async () => {
      notifyScheduled(() => observer, schedule);
      await expect(
        runObserved(
          () => observer,
          schedule,
          async () => 'done',
        ),
      ).resolves.toBe('done');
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

    expect(unhandled).toEqual([]);
  });

  it('contains a rejection whose error throws while it is logged', async () => {
    const hostile = new Error('check-in endpoint down');
    Object.defineProperty(hostile, 'detail', {
      enumerable: true,
      get() {
        throw new Error('getter exploded');
      },
    });
    const { observer } = recordingObserver({
      onSuccess: async () => {
        throw hostile;
      },
      onFailure: () => {
        throw hostile;
      },
    });

    const unhandled = await collectUnhandled(async () => {
      await expect(
        runObserved(
          () => observer,
          schedule,
          async () => 'done',
        ),
      ).resolves.toBe('done');
    });

    expect(unhandled).toEqual([]);
  });

  it('closes the run with an undefined handle when onStart returns nothing', async () => {
    const { observer, calls } = recordingObserver();
    const silentStart: ScheduledJobObserver = { ...observer, onStart: () => undefined };

    await runObserved(
      () => silentStart,
      schedule,
      async () => 'done',
    );

    expect(calls.map((c) => c.hook)).toEqual(['onSuccess']);
    expect(calls[0]?.args[0]).toBeUndefined();
  });
});
