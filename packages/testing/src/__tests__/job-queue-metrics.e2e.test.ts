import { metrics } from '@opentelemetry/api';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { queue } from '@openora/core/contracts';
import { createBullMqJobQueue, type BullMqJobQueue } from '@openora/core/server';
import { acquireTestRedisDatabase, type TestRedisDatabase } from '../redis.js';

const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
const provider = new MeterProvider({
  readers: [new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 3_600_000 })],
});

let redis: TestRedisDatabase;
let jobQueue: BullMqJobQueue;

beforeAll(async () => {
  redis = await acquireTestRedisDatabase();
  metrics.setGlobalMeterProvider(provider);
  jobQueue = createBullMqJobQueue(redis.url);
});

afterAll(async () => {
  await jobQueue.close();
  await provider.shutdown();
  metrics.disable();
  await redis.release();
});

async function executions(name: string): Promise<{ outcome: unknown; value: unknown }[]> {
  exporter.reset();
  await provider.forceFlush();
  return exporter
    .getMetrics()
    .flatMap((batch) => batch.scopeMetrics)
    .flatMap((scope) => scope.metrics)
    .filter((metric) => metric.descriptor.name === 'job_executions_total')
    .flatMap((metric) =>
      metric.dataPoints.map((point) => ({ attributes: point.attributes, value: point.value })),
    )
    .filter((point) => point.attributes['queue'] === name)
    .map((point) => ({ outcome: point.attributes['outcome'], value: point.value }));
}

function settled(name: string, outcome: string, count: number): Promise<void> {
  return expect
    .poll(async () => (await executions(name)).find((row) => row.outcome === outcome)?.value, {
      timeout: 15_000,
    })
    .toBe(count);
}

describe('job queue metrics through a real queue', () => {
  it('counts a completed run and a run that failed its last attempt', async () => {
    const name = 'metrics_probe';
    jobQueue.registerWorker<{ fail: boolean }>({
      queue: queue(name),
      schema: {
        parse: (data: unknown) => ({
          fail: typeof data === 'object' && data !== null && 'fail' in data && data.fail === true,
        }),
      },
      handler: ({ payload }) => {
        if (payload.fail) {
          throw new Error('job failed');
        }
      },
    });

    await jobQueue.enqueue(queue(name), { fail: false });
    await jobQueue.enqueue(queue(name), { fail: true }, { attempts: 1 });

    await settled(name, 'completed', 1);
    await settled(name, 'failed', 1);
  });
});
