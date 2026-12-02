import {
  metrics,
  type Attributes,
  type BatchObservableCallback,
  type Counter,
  type Histogram,
  type Meter,
  type ObservableGauge,
} from '@opentelemetry/api';
import { createLogger } from '../kernel/logger.js';
import { boundedLabel } from './labels.js';

export const PROVIDER_REQUEST_OUTCOMES = ['success', 'failure', 'timeout'] as const;
export type ProviderRequestOutcome = (typeof PROVIDER_REQUEST_OUTCOMES)[number];

export const PROVIDER_CALLBACK_OUTCOMES = ['accepted', 'rejected', 'duplicate', 'error'] as const;
export type ProviderCallbackOutcome = (typeof PROVIDER_CALLBACK_OUTCOMES)[number];

export type ProviderRequestLabels = { provider: string; operation: string };
export type ProviderCallbackLabels = { provider: string; type: string };

export type PendingSnapshot = { count: number; oldestAgeSeconds: number | null };

export type PendingItemsSource = {
  provider: string;
  kind: string;
  read(): Promise<PendingSnapshot>;
};

export type TrackRequestOptions<T> = {
  outcomeOf?: (result: T) => ProviderRequestOutcome;
  classifyError?: (error: unknown) => ProviderRequestOutcome;
};

export type ProviderMetrics = {
  recordRequest(
    labels: ProviderRequestLabels,
    outcome: ProviderRequestOutcome,
    durationMs: number,
  ): void;
  trackRequest<T>(
    labels: ProviderRequestLabels,
    call: () => Promise<T>,
    options?: TrackRequestOptions<T>,
  ): Promise<T>;
  recordCallback(labels: ProviderCallbackLabels, outcome: ProviderCallbackOutcome): void;
  registerPendingItems(source: PendingItemsSource): () => void;
};

const DURATION_BUCKETS_SECONDS = [0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60];

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
}

const REQUEST_OUTCOMES: ReadonlySet<string> = new Set(PROVIDER_REQUEST_OUTCOMES);
const CALLBACK_OUTCOMES: ReadonlySet<string> = new Set(PROVIDER_CALLBACK_OUTCOMES);
const FAILURE_LOG_INTERVAL_MS = 60_000;

const logger = createLogger('provider-metrics');
const rebinders = new Set<() => void>();

export function rebindProviderMetrics(): void {
  for (const rebind of rebinders) {
    safely(rebind);
  }
}
let failureLoggedAt = Number.NEGATIVE_INFINITY;

function safely(record: () => void): void {
  try {
    record();
  } catch (err) {
    const now = Date.now();
    if (now - failureLoggedAt >= FAILURE_LOG_INTERVAL_MS) {
      failureLoggedAt = now;
      logger.warn({ err }, 'provider metric not recorded');
    }
  }
}

function defaultClassifyError(error: unknown): ProviderRequestOutcome {
  return isTimeoutError(error) ? 'timeout' : 'failure';
}

type Instruments = {
  meter: Meter;
  requests: Counter;
  duration: Histogram;
  callbacks: Counter;
  pendingItems: ObservableGauge;
  pendingOldest: ObservableGauge;
  observePending: BatchObservableCallback;
};

export function createProviderMetrics(
  resolveMeter: () => Meter = () => metrics.getMeter('openora'),
): ProviderMetrics {
  const sources = new Set<PendingItemsSource>();
  let bound: Instruments | undefined;

  function bind(meter: Meter): Instruments {
    const pendingItems = meter.createObservableGauge('provider_pending_items', {
      description: 'Items waiting on an external provider',
      unit: '{item}',
    });
    const pendingOldest = meter.createObservableGauge('provider_pending_oldest_age_seconds', {
      description: 'Age of the oldest item waiting on an external provider',
      unit: 's',
    });
    const observePending: BatchObservableCallback = async (result) => {
      const snapshots = await Promise.all(
        [...sources].map(async (source) => {
          const snapshot = await source.read().catch(() => null);
          return { source, snapshot };
        }),
      );
      for (const { source, snapshot } of snapshots) {
        if (!snapshot) {
          continue;
        }
        const attributes: Attributes = {
          provider: boundedLabel(source.provider),
          kind: boundedLabel(source.kind),
        };
        result.observe(pendingItems, snapshot.count, attributes);
        if (snapshot.oldestAgeSeconds !== null) {
          result.observe(pendingOldest, snapshot.oldestAgeSeconds, attributes);
        }
      }
    };
    meter.addBatchObservableCallback(observePending, [pendingItems, pendingOldest]);
    return {
      meter,
      requests: meter.createCounter('provider_requests_total', {
        description: 'Outbound calls to an external provider',
        unit: '{request}',
      }),
      duration: meter.createHistogram('provider_request_duration_seconds', {
        description: 'Duration of outbound calls to an external provider',
        unit: 's',
        advice: { explicitBucketBoundaries: DURATION_BUCKETS_SECONDS },
      }),
      callbacks: meter.createCounter('provider_callbacks_total', {
        description: 'Inbound callbacks and webhooks from an external provider',
        unit: '{callback}',
      }),
      pendingItems,
      pendingOldest,
      observePending,
    };
  }

  function instruments(): Instruments {
    const meter = resolveMeter();
    if (bound?.meter !== meter) {
      bound?.meter.removeBatchObservableCallback(bound.observePending, [
        bound.pendingItems,
        bound.pendingOldest,
      ]);
      bound = bind(meter);
    }
    return bound;
  }

  function recordRequest(
    labels: ProviderRequestLabels,
    outcome: ProviderRequestOutcome,
    durationMs: number,
  ): void {
    const { requests, duration } = instruments();
    const attributes: Attributes = {
      provider: boundedLabel(labels.provider),
      operation: boundedLabel(labels.operation),
      outcome: REQUEST_OUTCOMES.has(outcome) ? outcome : 'failure',
    };
    requests.add(1, attributes);
    duration.record(durationMs / 1000, attributes);
  }

  rebinders.add(() => {
    instruments();
  });

  return {
    recordRequest(labels, outcome, durationMs) {
      safely(() => recordRequest(labels, outcome, durationMs));
    },
    async trackRequest<T>(
      labels: ProviderRequestLabels,
      call: () => Promise<T>,
      options: TrackRequestOptions<T> = {},
    ): Promise<T> {
      const startedAt = performance.now();
      let result: T;
      try {
        result = await call();
      } catch (error) {
        safely(() => {
          const classify = options.classifyError ?? defaultClassifyError;
          recordRequest(labels, classify(error), performance.now() - startedAt);
        });
        throw error;
      }
      safely(() => {
        const outcome = options.outcomeOf?.(result) ?? 'success';
        recordRequest(labels, outcome, performance.now() - startedAt);
      });
      return result;
    },
    recordCallback(labels, outcome) {
      safely(() => {
        instruments().callbacks.add(1, {
          provider: boundedLabel(labels.provider),
          type: boundedLabel(labels.type),
          outcome: CALLBACK_OUTCOMES.has(outcome) ? outcome : 'error',
        });
      });
    },
    registerPendingItems(source) {
      sources.add(source);
      safely(() => instruments());
      return () => {
        sources.delete(source);
      };
    },
  };
}

export const providerMetrics: ProviderMetrics = createProviderMetrics();
