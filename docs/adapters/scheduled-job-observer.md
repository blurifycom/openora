# Scheduled-Job Observer

## Interface

Source of truth: [`packages/core/src/contracts/adapters/scheduled-job-observer.ts`](../../packages/core/src/contracts/adapters/scheduled-job-observer.ts) - `ScheduledJobObserver`, `ScheduledJobSchedule`, and the `SCHEDULED_JOB_OBSERVER` token.

One hook watches every job registered through `JOB_QUEUE.schedule` (cron or `everyMs`), so a consumer can monitor all of them without per-job code. Core names **no vendor**: the port is the only seam. A cron check-in service, a metrics exporter or a tracing bridge is a consumer overlay.

## What it sees

- `onScheduled(schedule)` fires once the schedule is stored, on every boot of every process that registers it.
- `onStart(schedule)` fires when a worker picks up a run of a scheduled job and returns a handle of the observer's choosing. `ScheduledJobObserver<Handle>` types it, so an overlay that returns a check-in id declares `ScheduledJobObserver<string>` and gets that type back in the closing hook.
- `onSuccess(handle, durationMs)` or `onFailure(handle, error, durationMs)` closes that run with the handle `onStart` returned.
- `ScheduledJobSchedule` is the registered `RepeatOptions` (`cron` or `everyMs`, `timezone`) plus `scheduleId` and `queue`.

`unschedule` calls no hook; an observer that mirrors schedules elsewhere removes them on its own.

Only scheduled runs are observed. A job added with `enqueue` never reaches the observer. The schedule travels in the job payload envelope, so a worker process that never called `schedule` still reports the run with its cron or interval.

## Runs that never close, and runs that start twice

- A scheduled job has one attempt; a failed run is not retried, the next tick is the next run.
- A process killed mid-run (a crash, or a shutdown that outlasts the close window) leaves an `onStart` with no closing call.
- A run that holds its lock past the queue's lock duration is treated as stalled and started again on another worker, so the observer sees a second `onStart`. The first run may still close as a success.

Rely on the receiving service's own maximum runtime to time out an unclosed run, and do not assume one `onStart` per tick.

## Failure isolation

Every hook is wrapped: a throw is logged on `scheduled-job-observer` and never fails the job, changes its outcome or masks its own error. A hook may return a promise; it is not awaited, and a rejection is logged the same way, so a slow or failing endpoint never holds up or crashes the worker. If `onStart` throws, that run reports no `onSuccess` or `onFailure`. An `onStart` that returns a promise hands that promise to the closing hook as the handle; its rejection is logged and does not suppress the close. The synchronous part of a hook runs inline on the worker: keep it short, since a hook that blocks the event loop can push a run past its lock and get it started twice.

`onFailure` receives the job's error as thrown. Its message can carry player data, an amount or an address; scrub it before it leaves the process.

## Bind an observer (consumer overlay)

The default binding is a no-op (`noopScheduledJobObserver`, registered by `createApp`). An overlay plugin rebinds it by calling `ctx.provide(SCHEDULED_JOB_OBSERVER, ...)` in its `register`, with the `dependsOn` and registration order every other port overlay uses; the last registration wins. `BullMqJobQueue` resolves the observer lazily on each use, so an overlay registered after the queue is built still takes effect.
