# Application metrics

Openora exports application metrics over OTLP/HTTP, next to whatever you already use for traces and logs. This is separate from [usage telemetry](./telemetry.md), which is anonymous and goes to the Openora maintainers. Metrics go only where you point them.

## Turning it on

Set an OTLP endpoint. With none set, nothing is created and the instruments are no-ops.

- `OTEL_EXPORTER_OTLP_ENDPOINT` (or `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT`) turns metrics on. The standard `OTEL_EXPORTER_OTLP_*` variables apply, including `OTEL_EXPORTER_OTLP_HEADERS`.
- `OTEL_SERVICE_NAME` sets `service.name` (falls back to `SERVICE_NAME`, then `openora`).
- `deployment.environment.name` comes from `DEPLOYMENT_ENVIRONMENT`, then `NODE_ENV`. `OTEL_RESOURCE_ATTRIBUTES` overrides both.
- `OTEL_METRIC_EXPORT_INTERVAL` (default 60000 ms) and `OTEL_METRIC_EXPORT_TIMEOUT` (default 30000 ms, capped at the interval).
- `OTEL_SDK_DISABLED=true` or `OTEL_METRICS_EXPORTER=none` turns it off.

Export runs in the background. A collector that is down or slow logs one warning a minute and the next interval retries; it never blocks a request or crashes the process.

Openora registers its meter provider globally at boot and releases it on shutdown, so an app started after the previous one shut down exports again. While a meter provider is already registered (another app in the same process, or your own OpenTelemetry SDK), Openora logs that once, starts no provider of its own, and its instruments, queue gauges included, report through the registered one. Instruments created before boot, such as a pool or queue built early in a worker script, move to the provider once it starts. A metric that fails to record is logged by error name only, at most once a minute, and never fails the call it measures. An exporter that cannot be created leaves metrics off and the app boots.

Names follow Prometheus style (`_total`, `_seconds`) so they read the same in Prometheus, Mimir and Grafana without a rename step; each instrument also carries its OTel unit.

## Built-in metrics

| Metric                                 | Type      | Labels                                                                     |
| -------------------------------------- | --------- | -------------------------------------------------------------------------- |
| `job_queue_jobs`                       | gauge     | `queue`, `state` (`waiting`, `prioritized`, `active`, `failed`, `delayed`) |
| `job_queue_oldest_waiting_age_seconds` | gauge     | `queue`                                                                    |
| `job_executions_total`                 | counter   | `queue`, `outcome` (`completed`, `failed`)                                 |
| `job_execution_duration_seconds`       | histogram | `queue`, `outcome`                                                         |
| `db_pool_connections`                  | gauge     | `pool`, `state` (`active`, `idle`)                                         |
| `db_pool_pending_requests`             | gauge     | `pool`                                                                     |
| `db_pool_max_connections`              | gauge     | `pool`                                                                     |

Queue gauges are read once per export interval from Redis, for every queue the process has a worker or producer for; when metrics have not started, a worker-only process opens no extra queue connection. The oldest-waiting age covers the plain waiting list only, not prioritized jobs. `db_pool_pending_requests` counts queries waiting for a free connection, so it is not added to the connection count. Each replica reports the same queue totals, so aggregate with `max` across instances, not `sum`. `job_executions_total` counts attempts, so a job that retries counts each try.

## Provider calls

Adapters record outbound calls and inbound callbacks through `providerMetrics` from `@openora/core/server` (source: [`provider-metrics.ts`](../../packages/core/src/server/observability/provider-metrics.ts)):

- `trackRequest` wraps one outbound call with its provider and operation names and returns what the call returns.
- `recordRequest` records a call the adapter timed itself; `recordCallback` records one inbound callback or webhook with its type and outcome.
- `registerPendingItems` registers a reader that reports how many items wait on the provider and the age of the oldest; it returns a function that unregisters it.

The shared instance resolves the meter provider when it is used, so an adapter may import it at module load, before the app starts.

| Metric                                | Type      | Labels                                                                       |
| ------------------------------------- | --------- | ---------------------------------------------------------------------------- |
| `provider_requests_total`             | counter   | `provider`, `operation`, `outcome` (`success`, `failure`, `timeout`)         |
| `provider_request_duration_seconds`   | histogram | `provider`, `operation`, `outcome`                                           |
| `provider_callbacks_total`            | counter   | `provider`, `type`, `outcome` (`accepted`, `rejected`, `duplicate`, `error`) |
| `provider_pending_items`              | gauge     | `provider`, `kind`                                                           |
| `provider_pending_oldest_age_seconds` | gauge     | `provider`, `kind`                                                           |

`trackRequest` rethrows what the call throws and returns what it returns: a metric that fails to record, or an `outcomeOf` or `classifyError` that throws, is logged and never changes the call's result, so a completed payout is never reported as failed and retried. An unknown outcome is recorded as `failure` (requests) or `error` (callbacks). A timeout or abort error counts as `timeout`; pass `outcomeOf` to map a returned response (for example an HTTP 5xx) to `failure`, or `classifyError` to override the default. `read` runs once per export interval; keep it to a single indexed query, and a read that throws is skipped for that interval.

Labels are bounded on purpose: a value that is longer than 32 characters, has characters outside `a-z 0-9 _ . -`, or looks like an id or an amount is exported as `other`. A kept value is made of words split by `_`, `.` or `-`, each word letters only, except that one word may end in up to three digits (`trc20`, `sha256`, `oauth2`). A word that starts with or holds a digit inside, more than one numbered word, a hex run of 8 or more, or a run of 20 or more letters and digits sends the value to `other`. This filter is a safety net, not a guarantee: a username or a short word-like id still passes. Pass only values from a fixed list your adapter owns, such as its provider name and its operation names, and never a player id, an amount or an address.
