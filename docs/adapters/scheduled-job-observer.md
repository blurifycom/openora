# Scheduled-Job Observer

## Interface

Source of truth: [`packages/core/src/contracts/adapters/scheduled-job-observer.ts`](../../packages/core/src/contracts/adapters/scheduled-job-observer.ts) - `ScheduledJobObserver`, `ScheduledJobSchedule`, `ScheduledJobHandle`, and the `SCHEDULED_JOB_OBSERVER` token.

One hook watches every job registered through `JOB_QUEUE.schedule` (cron or `everyMs`), so a consumer can monitor all of them without per-job code. Core names **no vendor**: the port is the only seam. A cron check-in service, a metrics exporter or a tracing bridge is a consumer overlay.

## What it sees

- `onScheduled(schedule)` fires once the schedule is stored, on every boot of every process that registers it.
- `onStart(schedule)` fires when a worker picks up a run of a scheduled job and returns a handle of the observer's choosing (a string, a number or an object).
- `onSuccess(handle, durationMs)` or `onFailure(handle, error, durationMs)` closes that run with the handle `onStart` returned.
- `ScheduledJobSchedule` carries `scheduleId`, `queue`, and the registered `cron` or `everyMs` plus `timezone` when set.

Only scheduled runs are observed. A job added with `enqueue` never reaches the observer. The schedule travels in the job payload envelope, so a worker process that never called `schedule` still reports the run with its cron or interval. Each retry attempt of a scheduled job is its own run.

## Failure isolation

Every hook is synchronous and wrapped: a throw is logged on `scheduled-job-observer` and never fails the job, changes its retries or masks its own error. If `onStart` throws, that run reports no `onSuccess` or `onFailure`. Hooks run inline on the worker, so keep each one fast: hand the work to a client that buffers and returns at once.

## Bind an observer (consumer overlay)

The default binding is a no-op (`noopScheduledJobObserver`, registered by `createApp`). An overlay plugin rebinds it by calling `ctx.provide(SCHEDULED_JOB_OBSERVER, ...)` in its `register`, with the `dependsOn` and registration order every other port overlay uses; the last registration wins. `BullMqJobQueue` resolves the observer lazily on each use, so an overlay registered after the queue is built still takes effect.
