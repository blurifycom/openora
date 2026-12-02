import { afterEach, describe, expect, it } from 'vitest';
import { createJobQueueMetrics, type QueueStatsSource } from '../job-queue-metrics.js';
import { createHarness, type Harness } from './helpers.js';

let harness: Harness;

afterEach(async () => {
  await harness.runtime.shutdown();
});

function queueWith(counts: Record<string, number>, oldestAgeMs: number | null): QueueStatsSource {
  return {
    getJobCounts: async () => counts,
    getWaiting: async () => (oldestAgeMs === null ? [] : [{ timestamp: Date.now() - oldestAgeMs }]),
  };
}

describe('job queue metrics', () => {
  it('observes counts per state and the oldest waiting age per queue', async () => {
    harness = createHarness();
    createJobQueueMetrics(
      () => [
        ['wallet-settle', queueWith({ waiting: 4, active: 1, failed: 2, delayed: 0 }, 90_000)],
        ['mail-send', queueWith({ waiting: 0 }, null)],
      ],
      harness.meter,
    );
    const counts = await harness.collect('job_queue_jobs');
    const wallet = Object.fromEntries(
      counts
        .filter((p) => p.attributes['queue'] === 'wallet-settle')
        .map((p) => [p.attributes['state'], p.value]),
    );
    expect(wallet).toEqual({ waiting: 4, active: 1, failed: 2, delayed: 0 });
    const ages = Object.fromEntries(
      (await harness.collect('job_queue_oldest_waiting_age_seconds')).map((p) => [
        p.attributes['queue'],
        p.value,
      ]),
    );
    expect(ages['wallet-settle']).toBeGreaterThanOrEqual(90);
    expect(ages['wallet-settle']).toBeLessThan(100);
    expect(ages['mail-send']).toBe(0);
  });

  it('skips a queue whose stats cannot be read', async () => {
    harness = createHarness();
    createJobQueueMetrics(
      () => [
        [
          'broken',
          {
            getJobCounts: async () => {
              throw new Error('redis down');
            },
            getWaiting: async () => [],
          },
        ],
      ],
      harness.meter,
    );
    expect(await harness.collect('job_queue_jobs')).toEqual([]);
  });

  it('records completions and failures by queue, job and outcome', async () => {
    harness = createHarness();
    const queueMetrics = createJobQueueMetrics(() => [], harness.meter);
    queueMetrics.recordExecution({
      queue: 'wallet-settle',
      job: 'wallet-settle',
      outcome: 'completed',
      durationMs: 250,
    });
    queueMetrics.recordExecution({
      queue: 'wallet-settle',
      job: 'wallet-settle',
      outcome: 'failed',
      durationMs: null,
    });
    const points = await harness.collect('job_executions_total');
    expect(points.map((p) => p.attributes)).toEqual(
      expect.arrayContaining([
        { queue: 'wallet-settle', job: 'wallet-settle', outcome: 'completed' },
        { queue: 'wallet-settle', job: 'wallet-settle', outcome: 'failed' },
      ]),
    );
    expect(await harness.collect('job_execution_duration_seconds')).toHaveLength(1);
  });
});
