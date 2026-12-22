import * as z from 'zod';
import {
  ADMIN_USER_DIRECTORY,
  EXCHANGE_RATE_READER,
  MINUTE_MS,
  PLAY_ELIGIBILITY,
  RG_LIMIT_LEDGER,
  UuidSchema,
  WALLET_READER,
  queue,
  type JobQueueAdapter,
} from '@openora/core/contracts';
import { DRIZZLE, onValidEvent, optionalPort } from '@openora/core/server';
import { createRgStandingReader } from '../adapters/create-rg-standing-reader.js';
import { expireLapsedCoolingOffs } from '../service/rg-exclusion/expire-lapsed-cooling-offs.js';
import { expireStaleLimitChanges } from '../service/rg-limit-change/expire-stale-limit-changes.js';
import type { RgMonitorDeps } from '../service/rg-monitoring/deps.js';
import { evaluateUser } from '../service/rg-monitoring/evaluate-user.js';
import {
  RG_EVAL_TRIGGERS,
  SPORTSBOOK_RG_EVAL_TOPICS,
  type RgEvalTrigger,
} from '../service/rg-monitoring/rg-eval-triggers.js';
import { sweepRgFlags } from '../service/rg-monitoring/sweep-rg-flags.js';
import {
  complianceLogger,
  pivotCurrencyOf,
  startedRuntime,
  type ComplianceContainer,
  type CompliancePluginContext,
  type ComplianceRuntimeReader,
} from './shared.js';

const RG_EVAL_QUEUE = queue('rg-eval');
const RG_MONITOR_QUEUE = queue('rg-monitor');

const RgEvalJobSchema = z.object({
  userId: UuidSchema,
  trigger: z.enum(RG_EVAL_TRIGGERS),
});

const PLATFORM_RG_EVAL_TOPICS = [
  'wallet.deposit.completed',
  'gaming.round.ended',
  'rg.exclusion.login_blocked',
  'rg.limit.set',
] as const satisfies readonly RgEvalTrigger[];

export const rgMonitorDepsOf = (c: ComplianceContainer): RgMonitorDeps => ({
  drizzle: c.get(DRIZZLE),
  directory: optionalPort(c, ADMIN_USER_DIRECTORY) ?? null,
  ledger: c.get(RG_LIMIT_LEDGER),
});

export const rgStandingReaderOf = (c: ComplianceContainer) =>
  createRgStandingReader({
    drizzle: c.get(DRIZZLE),
    eligibility: c.get(PLAY_ELIGIBILITY),
    rates: c.get(EXCHANGE_RATE_READER),
    walletReader: c.get(WALLET_READER),
    pivotCurrency: pivotCurrencyOf(c),
  });

export function wireRgEvalEvents(
  { events }: CompliancePluginContext,
  runtime: ComplianceRuntimeReader,
): void {
  const enqueueEval = (userId: string, trigger: RgEvalTrigger, idempotencyKey?: string) =>
    startedRuntime(runtime).jobQueue.enqueue(
      RG_EVAL_QUEUE,
      { userId, trigger },
      { orderingKey: userId, ...(idempotencyKey ? { idempotencyKey } : {}) },
    );

  PLATFORM_RG_EVAL_TOPICS.forEach((topic) =>
    onValidEvent(events, topic, async ({ userId }) => {
      await enqueueEval(userId, topic);
    }),
  );
  SPORTSBOOK_RG_EVAL_TOPICS.forEach((topic) =>
    onValidEvent(events, topic, async ({ userId }, envelope) => {
      await enqueueEval(userId, topic, envelope && `rg-eval:${envelope.eventId}`);
    }),
  );
}

export function wireRgMonitoringJobs(
  { jobs }: CompliancePluginContext,
  runtime: ComplianceRuntimeReader,
): void {
  jobs.worker({
    queue: RG_EVAL_QUEUE,
    schema: RgEvalJobSchema,
    options: { serializeByOrderingKey: true },
    handler: async ({ payload: { userId, trigger } }) => {
      await evaluateUser(startedRuntime(runtime).selfService.monitoring, userId, trigger);
    },
  });

  jobs.worker({
    queue: RG_MONITOR_QUEUE,
    schema: z.object({}),
    handler: async () => {
      const { limitsOwner, selfService } = startedRuntime(runtime);
      await limitsOwner
        ?.healRecent()
        .catch((err: unknown) =>
          complianceLogger.error({ err }, 'compliance: rg limits heal failed'),
        );
      await expireLapsedCoolingOffs(selfService.rg);
      await expireStaleLimitChanges(selfService);
      await sweepRgFlags(selfService.monitoring);
    },
  });
}

export function scheduleRgMonitor(jobQueue: JobQueueAdapter): void {
  void jobQueue
    .schedule(RG_MONITOR_QUEUE, 'rg-monitor', {}, { everyMs: MINUTE_MS })
    .catch((err) => complianceLogger.error({ err }, 'rg-monitor schedule failed'));
}
