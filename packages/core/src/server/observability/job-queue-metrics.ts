import {
  type Attributes,
  type Counter,
  type Histogram,
  type BatchObservableCallback,
  type Meter,
} from '@opentelemetry/api';
import { boundedLabel } from './labels.js';
import { bindToMeter, globalMeter, safely, type MeterResolver } from './meter-binding.js';

const QUEUE_STATES = ['waiting', 'prioritized', 'active', 'failed', 'delayed'] as const;
const DURATION_BUCKETS_SECONDS = [0.01, 0.05, 0.1, 0.5, 1, 5, 15, 60, 300, 900];

export type QueueStatsSource = {
  getJobCounts(...states: (typeof QUEUE_STATES)[number][]): Promise<Record<string, number>>;
  getWaiting(start: number, end: number): Promise<{ timestamp: number }[]>;
};

type JobExecution = {
  queue: string;
  outcome: 'completed' | 'failed';
  durationMs: number | null;
};

export type JobQueueMetrics = {
  recordExecution(execution: JobExecution): void;
  dispose(): void;
};

export function createJobQueueMetrics(
  queues: () => Iterable<[string, QueueStatsSource]>,
  resolveMeter: MeterResolver = globalMeter,
): JobQueueMetrics {
  const binding = bindToMeter(resolveMeter, (meter: Meter) => {
    const jobs = meter.createObservableGauge('job_queue_jobs', {
      description: 'Jobs per queue and state',
      unit: '{job}',
    });
    const oldest = meter.createObservableGauge('job_queue_oldest_waiting_age_seconds', {
      description: 'Age of the oldest waiting job per queue',
      unit: 's',
    });
    const executions = meter.createCounter('job_executions_total', {
      description: 'Job attempts by queue and outcome',
      unit: '{job}',
    });
    const duration = meter.createHistogram('job_execution_duration_seconds', {
      description: 'Job attempt duration by queue and outcome',
      unit: 's',
      advice: { explicitBucketBoundaries: DURATION_BUCKETS_SECONDS },
    });

    const observe: BatchObservableCallback = async (result) => {
      await Promise.all(
        [...queues()].map(async ([name, queue]) => {
          const queueLabel = boundedLabel(name);
          const [counts, head] = await Promise.all([
            queue.getJobCounts(...QUEUE_STATES),
            queue.getWaiting(0, 0),
          ]).catch(() => [null, null] as const);
          if (!counts) {
            return;
          }
          for (const state of QUEUE_STATES) {
            result.observe(jobs, counts[state] ?? 0, { queue: queueLabel, state });
          }
          const oldestTimestamp = head?.[0]?.timestamp;
          result.observe(
            oldest,
            oldestTimestamp === undefined ? 0 : Math.max(0, (Date.now() - oldestTimestamp) / 1000),
            { queue: queueLabel },
          );
        }),
      );
    };
    meter.addBatchObservableCallback(observe, [jobs, oldest]);
    const instruments: { executions: Counter; duration: Histogram } = { executions, duration };
    return {
      instruments,
      release: () => meter.removeBatchObservableCallback(observe, [jobs, oldest]),
    };
  });

  return {
    recordExecution(execution) {
      safely(() => {
        const { executions, duration } = binding.current();
        const attributes: Attributes = {
          queue: boundedLabel(execution.queue),
          outcome: execution.outcome,
        };
        executions.add(1, attributes);
        if (execution.durationMs !== null) {
          duration.record(execution.durationMs / 1000, attributes);
        }
      });
    },
    dispose() {
      binding.release();
    },
  };
}
