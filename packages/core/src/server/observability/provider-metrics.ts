import { metrics, type Attributes, type Meter } from '@opentelemetry/api';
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

function defaultClassifyError(error: unknown): ProviderRequestOutcome {
  return isTimeoutError(error) ? 'timeout' : 'failure';
}

export function createProviderMetrics(meter: Meter = metrics.getMeter('openora')): ProviderMetrics {
  const requests = meter.createCounter('provider_requests_total', {
    description: 'Outbound calls to an external provider',
  });
  const duration = meter.createHistogram('provider_request_duration_seconds', {
    description: 'Duration of outbound calls to an external provider',
    unit: 's',
    advice: { explicitBucketBoundaries: DURATION_BUCKETS_SECONDS },
  });
  const callbacks = meter.createCounter('provider_callbacks_total', {
    description: 'Inbound callbacks and webhooks from an external provider',
  });
  const pendingItems = meter.createObservableGauge('provider_pending_items', {
    description: 'Items waiting on an external provider',
  });
  const pendingOldest = meter.createObservableGauge('provider_pending_oldest_age_seconds', {
    description: 'Age of the oldest item waiting on an external provider',
    unit: 's',
  });

  const sources = new Set<PendingItemsSource>();

  meter.addBatchObservableCallback(
    async (result) => {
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
    },
    [pendingItems, pendingOldest],
  );

  const recordRequest: ProviderMetrics['recordRequest'] = (labels, outcome, durationMs) => {
    const attributes: Attributes = {
      provider: boundedLabel(labels.provider),
      operation: boundedLabel(labels.operation),
      outcome,
    };
    requests.add(1, attributes);
    duration.record(durationMs / 1000, attributes);
  };

  return {
    recordRequest,
    async trackRequest(labels, call, options = {}) {
      const startedAt = performance.now();
      try {
        const result = await call();
        recordRequest(
          labels,
          options.outcomeOf?.(result) ?? 'success',
          performance.now() - startedAt,
        );
        return result;
      } catch (error) {
        const classify = options.classifyError ?? defaultClassifyError;
        recordRequest(labels, classify(error), performance.now() - startedAt);
        throw error;
      }
    },
    recordCallback(labels, outcome) {
      callbacks.add(1, {
        provider: boundedLabel(labels.provider),
        type: boundedLabel(labels.type),
        outcome,
      });
    },
    registerPendingItems(source) {
      sources.add(source);
      return () => {
        sources.delete(source);
      };
    },
  };
}

export const providerMetrics: ProviderMetrics = createProviderMetrics();
