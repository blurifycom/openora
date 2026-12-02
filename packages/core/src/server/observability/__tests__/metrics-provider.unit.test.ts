import { ExportResultCode } from '@opentelemetry/core';
import type { PushMetricExporter } from '@opentelemetry/sdk-metrics';
import { describe, expect, it } from 'vitest';
import {
  buildMetricsResource,
  isMetricsEnabled,
  resolveExportTiming,
  startMetrics,
} from '../metrics-provider.js';

const ENDPOINT = { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:1' };

describe('isMetricsEnabled', () => {
  it('is on only when an OTLP endpoint is configured', () => {
    expect(isMetricsEnabled({})).toBe(false);
    expect(isMetricsEnabled(ENDPOINT)).toBe(true);
    expect(
      isMetricsEnabled({ OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: 'http://c:4318/v1/metrics' }),
    ).toBe(true);
  });

  it.each([
    [{ ...ENDPOINT, OTEL_SDK_DISABLED: 'true' }],
    [{ ...ENDPOINT, OTEL_METRICS_EXPORTER: 'none' }],
  ])('honours the standard off switches %j', (env) => {
    expect(isMetricsEnabled(env)).toBe(false);
  });
});

describe('resolveExportTiming', () => {
  it('defaults and clamps the timeout to the interval', () => {
    expect(resolveExportTiming({})).toEqual({ intervalMs: 60_000, timeoutMs: 30_000 });
    expect(
      resolveExportTiming({
        OTEL_METRIC_EXPORT_INTERVAL: '5000',
        OTEL_METRIC_EXPORT_TIMEOUT: '9000',
      }),
    ).toEqual({ intervalMs: 5000, timeoutMs: 5000 });
  });

  it('ignores an invalid value', () => {
    expect(resolveExportTiming({ OTEL_METRIC_EXPORT_INTERVAL: 'abc' }).intervalMs).toBe(60_000);
  });
});

describe('buildMetricsResource', () => {
  it('carries the service name and deployment environment', () => {
    const attributes = buildMetricsResource({
      OTEL_SERVICE_NAME: 'api',
      DEPLOYMENT_ENVIRONMENT: 'stage',
    }).attributes;
    expect(attributes['service.name']).toBe('api');
    expect(attributes['deployment.environment.name']).toBe('stage');
  });
});

describe('startMetrics', () => {
  it('does nothing without an endpoint', () => {
    expect(startMetrics({})).toBeUndefined();
  });

  it('does not throw when the collector is unreachable', async () => {
    const runtime = startMetrics(
      { ...ENDPOINT, OTEL_METRIC_EXPORT_INTERVAL: '3600000', OTEL_METRIC_EXPORT_TIMEOUT: '500' },
      { registerGlobal: false, settleTimeoutMs: 300 },
    );
    expect(runtime).toBeDefined();
    runtime?.provider.getMeter('t').createCounter('c').add(1);
    await expect(runtime?.forceFlush()).resolves.toBeUndefined();
    await expect(runtime?.shutdown()).resolves.toBeUndefined();
  });

  it('does not throw when the exporter throws or reports failure', async () => {
    const exporter: PushMetricExporter = {
      export: () => {
        throw new Error('boom');
      },
      forceFlush: async () => {
        throw new Error('flush boom');
      },
      shutdown: async () => {
        throw new Error('shutdown boom');
      },
    };
    const runtime = startMetrics(
      { OTEL_METRIC_EXPORT_INTERVAL: '3600000' },
      { exporter, registerGlobal: false },
    );
    runtime?.provider.getMeter('t').createCounter('c').add(1);
    await expect(runtime?.forceFlush()).resolves.toBeUndefined();
    await expect(runtime?.shutdown()).resolves.toBeUndefined();

    const failing: PushMetricExporter = {
      export: (_batch, done) => done({ code: ExportResultCode.FAILED }),
      forceFlush: async () => undefined,
      shutdown: async () => undefined,
    };
    const second = startMetrics({}, { exporter: failing, registerGlobal: false });
    second?.provider.getMeter('t').createCounter('c').add(1);
    await expect(second?.forceFlush()).resolves.toBeUndefined();
    await second?.shutdown();
  });
});
