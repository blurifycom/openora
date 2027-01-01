import { MINUTE_MS } from '@openora/core/contracts';
import {
  createNoopMeter,
  metrics,
  type MeterProvider as MeterProviderApi,
} from '@opentelemetry/api';
import { ExportResultCode, type ExportResult } from '@opentelemetry/core';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import {
  detectResources,
  resourceAttributesEnvDetector,
  serviceNameEnvDetector,
  resourceFromAttributes,
  type Resource,
} from '@opentelemetry/resources';
import {
  MeterProvider,
  PeriodicExportingMetricReader,
  type PushMetricExporter,
  type ResourceMetrics,
} from '@opentelemetry/sdk-metrics';
import { createLogger } from '../kernel/logger.js';
import { rebindMeters } from './meter-binding.js';

type Env = Record<string, string | undefined>;

const DEFAULT_EXPORT_INTERVAL_MS = MINUTE_MS;
const DEFAULT_EXPORT_TIMEOUT_MS = 30_000;
const DEFAULT_SERVICE_NAME = 'openora';
const FAILURE_LOG_INTERVAL_MS = MINUTE_MS;
const SETTLE_TIMEOUT_MS = 5_000;

const logger = createLogger('metrics');

export type MetricsRuntime = {
  readonly provider: MeterProviderApi;
  forceFlush(): Promise<void>;
  shutdown(): Promise<void>;
};

export type MetricsOptions = {
  exporter?: PushMetricExporter;
  registerGlobal?: boolean;
  settleTimeoutMs?: number;
};

function isTrue(value: string | undefined): boolean {
  return value !== undefined && ['1', 'true', 'yes'].includes(value.trim().toLowerCase());
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export function isMetricsEnabled(env: Env = process.env): boolean {
  if (isTrue(env['OTEL_SDK_DISABLED']) || env['OTEL_METRICS_EXPORTER']?.trim() === 'none') {
    return false;
  }
  return (
    nonEmpty(env['OTEL_EXPORTER_OTLP_ENDPOINT']) !== undefined ||
    nonEmpty(env['OTEL_EXPORTER_OTLP_METRICS_ENDPOINT']) !== undefined
  );
}

function positiveInt(raw: string | undefined, fallback: number): number {
  const value = Number(raw);
  return raw !== undefined && Number.isInteger(value) && value > 0 ? value : fallback;
}

export function resolveExportTiming(env: Env): { intervalMs: number; timeoutMs: number } {
  const intervalMs = positiveInt(env['OTEL_METRIC_EXPORT_INTERVAL'], DEFAULT_EXPORT_INTERVAL_MS);
  const timeoutMs = positiveInt(env['OTEL_METRIC_EXPORT_TIMEOUT'], DEFAULT_EXPORT_TIMEOUT_MS);
  return { intervalMs, timeoutMs: Math.min(timeoutMs, intervalMs) };
}

export function buildMetricsResource(env: Env = process.env): Resource {
  const base = resourceFromAttributes({
    'service.name':
      nonEmpty(env['OTEL_SERVICE_NAME']) ?? nonEmpty(env['SERVICE_NAME']) ?? DEFAULT_SERVICE_NAME,
    'deployment.environment.name':
      nonEmpty(env['DEPLOYMENT_ENVIRONMENT']) ?? nonEmpty(env['NODE_ENV']) ?? 'development',
  });
  return base.merge(
    detectResources({ detectors: [resourceAttributesEnvDetector, serviceNameEnvDetector] }),
  );
}

class FailureTolerantExporter implements PushMetricExporter {
  private lastLoggedAt = Number.NEGATIVE_INFINITY;

  readonly selectAggregationTemporality: PushMetricExporter['selectAggregationTemporality'];
  readonly selectAggregation: PushMetricExporter['selectAggregation'];

  constructor(private readonly inner: PushMetricExporter) {
    this.selectAggregationTemporality = inner.selectAggregationTemporality?.bind(inner);
    this.selectAggregation = inner.selectAggregation?.bind(inner);
  }

  export(batch: ResourceMetrics, done: (result: ExportResult) => void): void {
    try {
      this.inner.export(batch, (result) => {
        if (result.code !== ExportResultCode.SUCCESS) {
          this.noteFailure(result.error);
        }
        done(result);
      });
    } catch (error) {
      this.noteFailure(error);
      done({ code: ExportResultCode.FAILED });
    }
  }

  async forceFlush(): Promise<void> {
    await this.inner.forceFlush().catch((error: unknown) => this.noteFailure(error));
  }

  async shutdown(): Promise<void> {
    await this.inner.shutdown().catch((error: unknown) => this.noteFailure(error));
  }

  private noteFailure(error: unknown): void {
    const now = Date.now();
    if (now - this.lastLoggedAt < FAILURE_LOG_INTERVAL_MS) {
      return;
    }
    this.lastLoggedAt = now;
    logger.warn({ err: error }, 'metrics export failed; will retry on the next interval');
  }
}

let globalOwner: MeterProvider | undefined;

export function isMetricsActive(): boolean {
  return metrics.getMeter('openora') !== createNoopMeter();
}

function createProvider(env: Env, exporter: PushMetricExporter | undefined): MeterProvider {
  const { intervalMs, timeoutMs } = resolveExportTiming(env);
  const reader = new PeriodicExportingMetricReader({
    exporter: new FailureTolerantExporter(exporter ?? new OTLPMetricExporter()),
    exportIntervalMillis: intervalMs,
    exportTimeoutMillis: timeoutMs,
  });
  return new MeterProvider({ resource: buildMetricsResource(env), readers: [reader] });
}

export function startMetrics(
  env: Env = process.env,
  options: MetricsOptions = {},
): MetricsRuntime | undefined {
  if (!options.exporter && !isMetricsEnabled(env)) {
    return undefined;
  }
  let provider: MeterProvider;
  try {
    provider = createProvider(env, options.exporter);
  } catch (err) {
    logger.warn({ err }, 'metrics not started: the exporter could not be created');
    return undefined;
  }
  const registerGlobal = options.registerGlobal !== false;
  if (registerGlobal) {
    if (!metrics.setGlobalMeterProvider(provider)) {
      logger.warn(
        'another meter provider is already registered globally; openora metrics go to that provider',
      );
      provider.shutdown().catch(() => undefined);
      rebindMeters();
      return undefined;
    }
    globalOwner = provider;
    rebindMeters();
  }
  const settleTimeoutMs = options.settleTimeoutMs ?? SETTLE_TIMEOUT_MS;
  let stopped: Promise<void> | undefined;
  return {
    provider,
    forceFlush: () =>
      settleWithin(
        provider.forceFlush().catch((err: unknown) => logger.warn({ err }, 'metrics flush failed')),
        settleTimeoutMs,
      ),
    shutdown: () => {
      stopped ??= (async () => {
        if (globalOwner === provider) {
          globalOwner = undefined;
          metrics.disable();
        }
        await settleWithin(
          provider
            .shutdown()
            .catch((err: unknown) => logger.warn({ err }, 'metrics shutdown failed')),
          settleTimeoutMs,
        );
      })();
      return stopped;
    },
  };
}

async function settleWithin(work: Promise<void>, timeoutMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    work,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    }),
  ]);
  clearTimeout(timer);
}
