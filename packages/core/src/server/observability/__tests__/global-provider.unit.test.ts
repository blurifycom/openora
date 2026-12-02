import { metrics } from '@opentelemetry/api';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { afterEach, describe, expect, it } from 'vitest';
import { registerDbPoolMetrics } from '../db-pool-metrics.js';
import { createJobQueueMetrics } from '../job-queue-metrics.js';
import { isMetricsActive, startMetrics, type MetricsRuntime } from '../metrics-provider.js';
import { providerMetrics } from '../provider-metrics.js';

const runtimes: MetricsRuntime[] = [];

afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.shutdown()));
  metrics.disable();
});

function start(): { exporter: InMemoryMetricExporter; runtime: MetricsRuntime } {
  const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const runtime = startMetrics({ OTEL_METRIC_EXPORT_INTERVAL: '3600000' }, { exporter });
  if (!runtime) {
    throw new Error('metrics runtime did not start');
  }
  runtimes.push(runtime);
  return { exporter, runtime };
}

async function exported(
  exporter: InMemoryMetricExporter,
  runtime: MetricsRuntime,
  name: string,
): Promise<unknown[]> {
  exporter.reset();
  await runtime.forceFlush();
  return exporter
    .getMetrics()
    .flatMap((batch) => batch.scopeMetrics)
    .flatMap((scope) => scope.metrics)
    .filter((metric) => metric.descriptor.name === name)
    .flatMap((metric) => metric.dataPoints.map((point) => point.value));
}

describe('provider metrics through the global meter provider', () => {
  it('records through the shared instance imported before metrics started', async () => {
    const { exporter, runtime } = start();

    await providerMetrics.trackRequest({ provider: 'psp', operation: 'payout' }, async () => 1);

    expect(await exported(exporter, runtime, 'provider_requests_total')).toEqual([1]);
  });

  it('reports pending items registered before metrics started', async () => {
    const stop = providerMetrics.registerPendingItems({
      provider: 'psp',
      kind: 'withdrawal',
      read: async () => ({ count: 4, oldestAgeSeconds: 30 }),
    });
    try {
      const { exporter, runtime } = start();
      expect(await exported(exporter, runtime, 'provider_pending_items')).toEqual([4]);
    } finally {
      stop();
    }
  });

  it('keeps exporting after one runtime shuts down and another starts', async () => {
    const first = start();
    await first.runtime.shutdown();
    runtimes.splice(runtimes.indexOf(first.runtime), 1);

    const second = start();
    providerMetrics.recordCallback({ provider: 'psp', type: 'deposit_confirmed' }, 'accepted');

    expect(await exported(second.exporter, second.runtime, 'provider_callbacks_total')).toEqual([
      1,
    ]);
  });

  it('exports pool and job metrics built before metrics started', async () => {
    const stopPool = registerDbPoolMetrics(() => [
      ['main', { totalCount: 3, idleCount: 1, waitingCount: 2, options: { max: 10 } }],
    ]);
    const jobs = createJobQueueMetrics(() => []);
    try {
      const { exporter, runtime } = start();
      jobs.recordExecution({ queue: 'payouts', outcome: 'completed', durationMs: 5 });

      expect(await exported(exporter, runtime, 'db_pool_pending_requests')).toEqual([2]);
      expect(await exported(exporter, runtime, 'job_executions_total')).toEqual([1]);
    } finally {
      stopPool();
      jobs.dispose();
    }
  });

  it('stops observing a pool once it is released', async () => {
    const { exporter, runtime } = start();
    const stopPool = registerDbPoolMetrics(() => [
      ['main', { totalCount: 3, idleCount: 1, waitingCount: 2, options: { max: 10 } }],
    ]);
    stopPool();

    expect(await exported(exporter, runtime, 'db_pool_pending_requests')).toEqual([]);
  });

  it('refuses a second runtime while the first owns the global provider', async () => {
    const first = start();
    const second = startMetrics(
      { OTEL_METRIC_EXPORT_INTERVAL: '3600000' },
      { exporter: new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE) },
    );

    expect(second).toBeUndefined();
    providerMetrics.recordCallback({ provider: 'psp', type: 'deposit_confirmed' }, 'accepted');
    expect(await exported(first.exporter, first.runtime, 'provider_callbacks_total')).toEqual([1]);
  });

  it('does not release a newer owner when an old runtime shuts down again', async () => {
    const first = start();
    await first.runtime.shutdown();
    runtimes.splice(runtimes.indexOf(first.runtime), 1);
    const second = start();

    await first.runtime.shutdown();
    providerMetrics.recordCallback({ provider: 'psp', type: 'deposit_confirmed' }, 'accepted');

    expect(isMetricsActive()).toBe(true);
    expect(await exported(second.exporter, second.runtime, 'provider_callbacks_total')).toEqual([
      1,
    ]);
  });

  it('reports metrics inactive after the owner shuts down', async () => {
    const { runtime } = start();
    expect(isMetricsActive()).toBe(true);

    await runtime.shutdown();

    expect(isMetricsActive()).toBe(false);
  });

  it('does not observe a released job queue again when a late run records', async () => {
    const { exporter, runtime } = start();
    let reads = 0;
    const jobs = createJobQueueMetrics(() => {
      reads += 1;
      return [];
    });
    jobs.dispose();

    jobs.recordExecution({ queue: 'payouts', outcome: 'completed', durationMs: 5 });
    await exported(exporter, runtime, 'job_queue_jobs');

    expect(reads).toBe(0);
  });

  it('reports through a provider registered outside openora', async () => {
    const jobs = createJobQueueMetrics(() => [
      [
        'payouts',
        {
          getJobCounts: async () => ({ waiting: 2 }),
          getWaiting: async () => [],
        },
      ],
    ]);
    const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    const foreign = new MeterProvider({
      readers: [new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 3_600_000 })],
    });
    try {
      expect(isMetricsActive()).toBe(false);
      metrics.setGlobalMeterProvider(foreign);
      const refused = startMetrics(
        { OTEL_METRIC_EXPORT_INTERVAL: '3600000' },
        { exporter: new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE) },
      );

      expect(refused).toBeUndefined();
      expect(isMetricsActive()).toBe(true);
      await foreign.forceFlush();
      const names = exporter
        .getMetrics()
        .flatMap((batch) => batch.scopeMetrics)
        .flatMap((scope) => scope.metrics)
        .map((metric) => metric.descriptor.name);
      expect(names).toContain('job_queue_jobs');
    } finally {
      jobs.dispose();
      await foreign.shutdown();
    }
  });
});
