import type { Attributes, Meter } from '@opentelemetry/api';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  type MetricData,
} from '@opentelemetry/sdk-metrics';
import { startMetrics, type MetricsRuntime } from '../metrics-provider.js';

type ObservedPoint = { attributes: Attributes; value: unknown };

export type Harness = {
  meter: Meter;
  runtime: MetricsRuntime;
  collect(name: string): Promise<ObservedPoint[]>;
};

export function createHarness(
  temporality: AggregationTemporality = AggregationTemporality.CUMULATIVE,
): Harness {
  const exporter = new InMemoryMetricExporter(temporality);
  const runtime = startMetrics(
    { OTEL_METRIC_EXPORT_INTERVAL: '3600000' },
    { exporter, registerGlobal: false },
  );
  if (!runtime) {
    throw new Error('metrics runtime did not start');
  }
  return {
    meter: runtime.provider.getMeter('test'),
    runtime,
    async collect(name) {
      exporter.reset();
      await runtime.forceFlush();
      const found = exporter
        .getMetrics()
        .flatMap((batch) => batch.scopeMetrics)
        .flatMap((scope) => scope.metrics)
        .filter((metric: MetricData) => metric.descriptor.name === name);
      return found.flatMap((metric) =>
        metric.dataPoints.map((point): ObservedPoint => ({
          attributes: point.attributes,
          value: point.value,
        })),
      );
    },
  };
}
