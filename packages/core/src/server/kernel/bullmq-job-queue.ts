import {
  Queue,
  Worker,
  type ConnectionOptions,
  type Job,
  type JobsOptions,
  type RedisConnection,
} from 'bullmq';
import {
  createCell,
  MINUTE_MS,
  queue,
  type Cell,
  type JobQueueAdapter,
  type QueueName,
  type EnqueueOptions,
  type RepeatOptions,
  type JobContext,
  type WorkerRegistration,
  type ScheduledJobSchedule,
} from '@openora/core/contracts';
import { createJobQueueMetrics } from '../observability/job-queue-metrics.js';
import { isMetricsActive } from '../observability/metrics-provider.js';
import type { Logger } from 'pino';
import { createLogger } from './logger.js';
import {
  noopScheduledJobObserver,
  notifyScheduled,
  runObserved,
  type ObserverResolver,
} from './scheduled-job-observation.js';

type AnyWorker = WorkerRegistration<unknown>;

const RETAIN_COMPLETED = { age: 24 * 60 * 60, count: 10_000 };
const RETAIN_FAILED = { age: 7 * 24 * 60 * 60, count: 10_000 };
const RETENTION = { removeOnComplete: RETAIN_COMPLETED, removeOnFail: RETAIN_FAILED };

const ERROR_LOG_INTERVAL_MS = MINUTE_MS;

const CLOSE_SETTLE_MS = 2_000;

const PROBE_QUEUE = queue('readiness-probe');

type JobEnvelope = {
  payload: unknown;
  meta: Record<string, string | undefined>;
  schedule?: ScheduledJobSchedule;
};

function toJobId(idempotencyKey: string): string {
  const encoded = idempotencyKey.replaceAll('%', '%25').replaceAll(':', '%3A');
  return /^\d+$/.test(encoded) ? `key-${encoded}` : encoded;
}

function keepErrorListenerAfterClose(connection: RedisConnection): void {
  const removeAllListeners = connection.removeAllListeners.bind(connection);
  connection.removeAllListeners = (event) => {
    removeAllListeners(event);
    return connection.on('error', () => undefined);
  };
}

type BullMqDeps = {
  logger: Logger;
  connection: ConnectionOptions;
  observer: ObserverResolver;
  queues: Map<string, Queue<JobEnvelope>>;
  workers: Set<Worker<JobEnvelope>>;
  orderingWarned: Set<string>;
  pending: Set<Promise<unknown>>;
  metrics: ReturnType<typeof createJobQueueMetrics>;
  redisErrors: Cell<{ loggedAt: number; muted: number }>;
};

function warnOrderingIgnored(deps: BullMqDeps, queueName: QueueName): void {
  if (deps.orderingWarned.has(queueName)) {
    return;
  }
  deps.orderingWarned.add(queueName);
  deps.logger.warn(
    { queue: queueName },
    '[bullmq-job-queue] orderingKey is not honoured by this driver (no ordering groups in OSS BullMQ); jobs run unordered',
  );
}

function enqueue<T>(
  deps: BullMqDeps,
  queueName: QueueName,
  payload: T,
  opts: EnqueueOptions = {},
): Promise<{ id: string }> {
  if (opts.orderingKey) {
    warnOrderingIgnored(deps, queueName);
  }

  const envelope: JobEnvelope = {
    payload,
    meta: { ...opts.meta, idempotencyKey: opts.idempotencyKey },
  };

  const jobOpts: JobsOptions = {
    jobId: opts.idempotencyKey ? toJobId(opts.idempotencyKey) : undefined,
    delay: opts.delayMs,
    attempts: opts.attempts,
    backoff: opts.backoff ? { type: opts.backoff.type, delay: opts.backoff.delayMs } : undefined,
    priority: opts.priority,
    ...RETENTION,
  };

  return track(
    deps,
    getQueue(deps, queueName)
      .add(queueName, envelope, jobOpts)
      .then((job) => ({ id: job.id ?? '' })),
  );
}

function registerWorker<T>(deps: BullMqDeps, registration: WorkerRegistration<T>): void {
  const reg = registration as AnyWorker;
  const queueName = registration.queue;

  const worker = new Worker<JobEnvelope>(
    queueName,
    (job) =>
      runObserved(deps.observer, job.data.schedule, async () => {
        const ctx: JobContext<unknown> = {
          id: job.id ?? '',
          name: queueName,
          payload: reg.schema.parse(job.data.payload),
          attempt: job.attemptsMade + 1,
          enqueuedAt: new Date(job.timestamp),
          meta: job.data.meta,
        };
        await reg.handler(ctx);
      }),
    { connection: deps.connection, concurrency: registration.options?.concurrency ?? 1 },
  );

  keepErrorListenerAfterClose(worker['connection']);
  keepErrorListenerAfterClose(worker['blockingConnection']);
  if (isMetricsActive()) {
    getQueue(deps, queueName);
  }
  worker.on('error', (error) => logRedisError(deps, queueName, error));
  worker.on('completed', (job) => recordExecution(deps, queueName, job, 'completed'));
  worker.on('failed', (job, error) => {
    if (!job) {
      return;
    }
    recordExecution(deps, queueName, job, 'failed');
    const maxAttempts = job.opts.attempts ?? 1;
    if (job.attemptsMade < maxAttempts) {
      return;
    }
    void deadLetter(deps, reg, job, error);
  });

  deps.workers.add(worker);
}

function schedule<T>(
  deps: BullMqDeps,
  queueName: QueueName,
  { scheduleId, payload, repeat }: { scheduleId: string; payload: T; repeat: RepeatOptions },
): Promise<void> {
  const jobSchedule: ScheduledJobSchedule = { ...repeat, scheduleId, queue: queueName };
  const envelope: JobEnvelope = { payload, meta: {}, schedule: jobSchedule };
  return track(
    deps,
    getQueue(deps, queueName)
      .upsertJobScheduler(
        scheduleId,
        { pattern: repeat.cron, every: repeat.everyMs, tz: repeat.timezone },
        { name: queueName, data: envelope, opts: RETENTION },
      )
      .then(() => notifyScheduled(deps.observer, jobSchedule)),
  );
}

function unschedule(deps: BullMqDeps, queueName: QueueName, scheduleId: string): Promise<void> {
  return track(
    deps,
    getQueue(deps, queueName)
      .removeJobScheduler(scheduleId)
      .then(() => undefined),
  );
}

function settleWithin(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    void work.finally(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function close(deps: BullMqDeps): Promise<void> {
  deps.metrics.dispose();
  const workers = [...deps.workers];
  await settleWithin(
    Promise.allSettled([...workers.map((w) => w.waitUntilReady()), ...deps.pending]),
    CLOSE_SETTLE_MS,
  );
  await Promise.allSettled([...deps.workers].map((w) => w.close()));
  await Promise.allSettled([...deps.queues.values()].map((q) => q.close()));
}

function recordExecution(
  deps: BullMqDeps,
  queueName: string,
  job: Job<JobEnvelope>,
  outcome: 'completed' | 'failed',
) {
  deps.metrics.recordExecution({
    queue: queueName,
    outcome,
    durationMs: job.processedOn !== undefined ? Date.now() - job.processedOn : null,
  });
}

async function ping(deps: BullMqDeps): Promise<void> {
  const probeQueue = getQueue(deps, PROBE_QUEUE);
  const client = await probeQueue.client;
  if (client.status !== 'ready') {
    throw new Error('Redis is not ready');
  }
  await client.get(probeQueue.toKey('ping'));
}

function track<T>(deps: BullMqDeps, write: Promise<T>): Promise<T> {
  deps.pending.add(write);
  const settled = () => deps.pending.delete(write);
  write.then(settled, settled);
  return write;
}

function getQueue(deps: BullMqDeps, queueName: QueueName): Queue<JobEnvelope> {
  const existing = deps.queues.get(queueName);
  if (existing) {
    return existing;
  }
  const created = new Queue<JobEnvelope>(queueName, {
    connection: deps.connection,
    skipMetasUpdate: queueName === PROBE_QUEUE,
  });
  keepErrorListenerAfterClose(created['connection']);
  created.on('error', (error) => logRedisError(deps, queueName, error));
  deps.queues.set(queueName, created);
  return created;
}

function logRedisError(deps: BullMqDeps, queueName: string, error: Error): void {
  const now = Date.now();
  const { loggedAt, muted } = deps.redisErrors.get();
  if (now - loggedAt < ERROR_LOG_INTERVAL_MS) {
    deps.redisErrors.set({ loggedAt, muted: muted + 1 });
    return;
  }
  deps.logger.error(
    { queue: queueName, message: error.message, suppressed: muted },
    '[bullmq-job-queue] redis error; further redis errors muted for 60s',
  );
  deps.redisErrors.set({ loggedAt: now, muted: 0 });
}

async function deadLetter(
  deps: BullMqDeps,
  worker: AnyWorker,
  job: Job<JobEnvelope>,
  error: Error,
): Promise<void> {
  const ctx: JobContext<unknown> = {
    id: job.id ?? '',
    name: worker.queue,
    payload: job.data.payload,
    attempt: job.attemptsMade,
    enqueuedAt: new Date(job.timestamp),
    meta: job.data.meta,
  };
  deps.logger.error(
    { queue: ctx.name, jobId: ctx.id, attempt: ctx.attempt, err: error },
    '[bullmq-job-queue] job exhausted retries -> dead-letter',
  );
  if (worker.onDeadLetter) {
    try {
      await worker.onDeadLetter(ctx, error);
    } catch (hookErr) {
      deps.logger.error(
        { queue: ctx.name, jobId: ctx.id, err: hookErr },
        '[bullmq-job-queue] onDeadLetter hook threw',
      );
    }
  }
}

export function createBullMqJobQueue(
  redisUrl: string,
  observer: ObserverResolver = () => noopScheduledJobObserver,
) {
  const queues = new Map<string, Queue<JobEnvelope>>();
  const deps: BullMqDeps = {
    logger: createLogger('bullmq-job-queue'),
    connection: { url: redisUrl, maxRetriesPerRequest: null },
    observer,
    queues,
    workers: new Set(),
    orderingWarned: new Set(),
    pending: new Set(),
    metrics: createJobQueueMetrics(() => queues),
    redisErrors: createCell({ loggedAt: Number.NEGATIVE_INFINITY, muted: 0 }),
  };
  return {
    enqueue: <T>(queueName: QueueName, payload: T, opts?: EnqueueOptions) =>
      enqueue(deps, queueName, payload, opts),
    registerWorker: <T>(registration: WorkerRegistration<T>) => registerWorker(deps, registration),
    schedule: <T>(queueName: QueueName, scheduleId: string, payload: T, repeat: RepeatOptions) =>
      schedule(deps, queueName, { scheduleId, payload, repeat }),
    unschedule: (queueName: QueueName, scheduleId: string) =>
      unschedule(deps, queueName, scheduleId),
    ping: () => ping(deps),
    close: () => close(deps),
  } satisfies JobQueueAdapter & { ping: () => Promise<void> };
}

export type BullMqJobQueue = ReturnType<typeof createBullMqJobQueue>;
