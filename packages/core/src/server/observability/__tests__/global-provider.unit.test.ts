import { metrics } from '@opentelemetry/api';
import { InMemoryMetricExporter, AggregationTemporality } from '@opentelemetry/sdk-metrics';
import { afterEach, describe, expect, it } from 'vitest';
import { providerMetrics } from '../provider-metrics.js';
import { startMetrics, type MetricsRuntime } from '../metrics-provider.js';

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
});
