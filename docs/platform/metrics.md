# Application metrics

Openora exports application metrics over OTLP/HTTP, next to whatever you already use for traces and logs. This is separate from [usage telemetry](./telemetry.md), which is anonymous and goes to the Openora maintainers. Metrics go only where you point them.

## Turning it on

Set an OTLP endpoint. With none set, nothing is created and the instruments are no-ops.

- `OTEL_EXPORTER_OTLP_ENDPOINT` (or `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT`) turns metrics on. The standard `OTEL_EXPORTER_OTLP_*` variables apply, including `OTEL_EXPORTER_OTLP_HEADERS`.
- `OTEL_SERVICE_NAME` sets `service.name` (falls back to `SERVICE_NAME`, then `openora`).
- `deployment.environment` comes from `DEPLOYMENT_ENVIRONMENT`, then `NODE_ENV`. `OTEL_RESOURCE_ATTRIBUTES` overrides both.
- `OTEL_METRIC_EXPORT_INTERVAL` (default 60000 ms) and `OTEL_METRIC_EXPORT_TIMEOUT` (default 30000 ms, capped at the interval).
- `OTEL_SDK_DISABLED=true` or `OTEL_METRICS_EXPORTER=none` turns it off.

Export runs in the background. A collector that is down or slow logs one warning a minute and the next interval retries; it never blocks a request or crashes the process.

## Built-in metrics

| Metric                                 | Type      | Labels                                                      |
| -------------------------------------- | --------- | ----------------------------------------------------------- |
| `job_queue_jobs`                       | gauge     | `queue`, `state` (`waiting`, `active`, `failed`, `delayed`) |
| `job_queue_oldest_waiting_age_seconds` | gauge     | `queue`                                                     |
| `job_executions_total`                 | counter   | `queue`, `job`, `outcome` (`completed`, `failed`)           |
| `job_execution_duration_seconds`       | histogram | `queue`, `job`, `outcome`                                   |
| `db_pool_connections`                  | gauge     | `pool`, `state` (`active`, `idle`, `waiting`)               |
| `db_pool_max_connections`              | gauge     | `pool`                                                      |

Queue gauges are read once per export interval from Redis, for every queue the process has a worker or producer for. Each replica reports the same queue totals, so aggregate with `max` across instances, not `sum`. `job_executions_total` counts attempts, so a job that retries counts each try.

## Provider calls

Adapters record outbound calls and inbound callbacks through `providerMetrics` from `@openora/core/server`:

```ts
import { providerMetrics } from '@openora/core/server';

const quote = await providerMetrics.trackRequest(
  { provider: 'acme-psp', operation: 'create_deposit' },
  () => client.createDeposit(input),
);

providerMetrics.recordCallback({ provider: 'acme-psp', type: 'deposit_confirmed' }, 'accepted');

const stop = providerMetrics.registerPendingItems({
  provider: 'acme-psp',
  kind: 'withdrawal',
  read: async () => ({ count: 4, oldestAgeSeconds: 310 }),
});
```

| Metric                                | Type      | Labels                                                                       |
| ------------------------------------- | --------- | ---------------------------------------------------------------------------- |
| `provider_requests_total`             | counter   | `provider`, `operation`, `outcome` (`success`, `failure`, `timeout`)         |
| `provider_request_duration_seconds`   | histogram | `provider`, `operation`, `outcome`                                           |
| `provider_callbacks_total`            | counter   | `provider`, `type`, `outcome` (`accepted`, `rejected`, `duplicate`, `error`) |
| `provider_pending_items`              | gauge     | `provider`, `kind`                                                           |
| `provider_pending_oldest_age_seconds` | gauge     | `provider`, `kind`                                                           |

`trackRequest` rethrows what the call throws. A timeout or abort error counts as `timeout`; pass `outcomeOf` to map a returned response (for example an HTTP 5xx) to `failure`, or `classifyError` to override the default. `read` runs once per export interval; keep it to a single indexed query, and a read that throws is skipped for that interval.

Labels are bounded on purpose: a value that is longer than 32 characters, has characters outside `a-z 0-9 _ . -`, or looks like an id (a UUID, a long hex or digit run) is exported as `other`. Never pass a player id, an amount or an address as a label value.
