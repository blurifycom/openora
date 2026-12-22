import * as z from 'zod';
import {
  AUDIT_WRITER,
  BonusForfeitReasonSchema,
  EXCHANGE_RATE_READER,
  IDENTITY_READER,
  UuidSchema,
  createCell,
  queue,
  type BonusForfeitHeldArgs,
  type BonusForfeitOutcome,
  type BonusForfeitReason,
  type BonusGrantArgs,
  type BonusGrantCommands,
  type BonusLifecycleCommands,
  type JobQueueAdapter,
  type RgInitiator,
  type Uuid,
} from '@openora/core/contracts';
import { DRIZZLE, EVENT_BUS, optionalPort, type DrizzleTx } from '@openora/core/server';
import { grantsFindTool, grantsSummaryTool } from '../contract/index.js';
import { grantBonus } from '../service/grant/grant-bonus.js';
import { forfeitGrant } from '../service/grant/forfeit-grant.js';
import {
  expireDueGrants,
  forfeitAllGrantsFor,
  forfeitHeldGrants,
} from '../service/grant/forfeit-held-grants.js';
import { findGrants } from '../service/grant/find-grants.js';
import { summarizeGrants } from '../service/grant/summarize-grants.js';
import { GrantNotFoundError, GrantNotForfeitableError } from '../service/grant/grant.errors.js';
import type { GrantDeps, GrantLifecycleDeps } from '../service/shared/deps.js';
import {
  bonusConfigOf,
  bonusLogger,
  bonusPlayEligibilityOf,
  type BonusContainer,
  type BonusPluginContext,
} from './shared.js';

const EXPIRY_QUEUE = queue('promo-bonus-expiry');
const FORFEIT_QUEUE = queue('promo-bonus-forfeit');
const EXPIRY_CRON = '*/15 * * * *';
const MONEY_JOB_RETRY = { attempts: 5, backoff: { type: 'exponential', delayMs: 1000 } } as const;

const EmptyJobPayloadSchema = z.object({});

const ForfeitJobSchema = z.object({
  userId: UuidSchema,
  reason: BonusForfeitReasonSchema,
  actorId: UuidSchema.nullable(),
  actorIsAdmin: z.boolean(),
});

type ForfeitTrigger = {
  topic: string;
  userId: Uuid;
  actorId: Uuid;
  reason: BonusForfeitReason;
  initiatedBy: RgInitiator;
};

export function grantDepsOf(c: BonusContainer): GrantDeps {
  return {
    audit: c.get(AUDIT_WRITER),
    concurrency: bonusConfigOf(c).grantConcurrency,
    rates: optionalPort(c, EXCHANGE_RATE_READER),
  };
}

export function lazyGrantLifecycle() {
  const resolved = createCell<GrantLifecycleDeps | null>(null);
  return {
    resolve: (c: BonusContainer) => {
      const known = resolved.get();
      if (known) {
        return known;
      }
      const deps: GrantLifecycleDeps = {
        drizzle: c.get(DRIZZLE),
        audit: c.get(AUDIT_WRITER),
        events: c.get(EVENT_BUS),
        playEligibility: bonusPlayEligibilityOf(c),
        concurrency: bonusConfigOf(c).grantConcurrency,
      };
      resolved.set(deps);
      return deps;
    },
    current: resolved.get,
  };
}

export function registerGrantTools(ctx: BonusPluginContext) {
  ctx.mcp.tool(grantsSummaryTool, (c) => {
    const summary = { drizzle: c.get(DRIZZLE) };
    return (input) => summarizeGrants(summary, input);
  });
  ctx.mcp.tool(grantsFindTool, (c) => {
    const grants = { drizzle: c.get(DRIZZLE), identity: c.get(IDENTITY_READER) };
    return (input) => findGrants(grants, input);
  });
}

export function createBonusLifecyclePort(service: GrantLifecycleDeps): BonusLifecycleCommands {
  return {
    async forfeit(grantId, reason, note): Promise<BonusForfeitOutcome> {
      try {
        const closed = await forfeitGrant(service, { grantId, reason, note });
        return {
          ok: true,
          grantId: closed.grantId,
          userId: closed.userId,
          currency: closed.currency,
          forfeitedAmount: closed.forfeitedAmount,
        };
      } catch (err) {
        if (err instanceof GrantNotFoundError) {
          return { ok: false, reason: 'not_found' };
        }
        if (err instanceof GrantNotForfeitableError) {
          return { ok: false, reason: 'not_forfeitable' };
        }
        throw err;
      }
    },
    async forfeitHeld(tx: DrizzleTx, args: BonusForfeitHeldArgs) {
      const closed = await forfeitHeldGrants(service, tx, args);
      return closed.map(({ grantId, userId, currency, forfeitedAmount }) => ({
        grantId,
        userId,
        currency,
        forfeitedAmount,
      }));
    },
  };
}

export function bonusGrantPort(deps: GrantDeps): BonusGrantCommands {
  return { grant: (tx: DrizzleTx, args: BonusGrantArgs) => grantBonus(deps, tx, args) };
}

function registerExpiryWorker(
  ctx: BonusPluginContext,
  currentLifecycle: () => GrantLifecycleDeps | null,
) {
  ctx.jobs.worker({
    queue: EXPIRY_QUEUE,
    schema: EmptyJobPayloadSchema,
    handler: async () => {
      const lifecycle = currentLifecycle();
      if (!lifecycle) {
        bonusLogger.warn('promo-bonus-expiry sweep skipped - grant lifecycle not resolved yet');
        return;
      }
      const closed = await expireDueGrants(lifecycle);
      if (closed.length > 0) {
        bonusLogger.info({ grants: closed.length }, 'promo bonus grants expired');
      }
    },
  });
}

function registerForfeitWorker(
  ctx: BonusPluginContext,
  currentLifecycle: () => GrantLifecycleDeps | null,
) {
  ctx.jobs.worker({
    queue: FORFEIT_QUEUE,
    schema: ForfeitJobSchema,
    handler: async ({ payload }) => {
      const lifecycle = currentLifecycle();
      if (!lifecycle) {
        throw new Error('promo-bonus-forfeit: grant lifecycle not resolved yet');
      }
      await forfeitAllGrantsFor(
        lifecycle,
        payload.userId,
        payload.reason,
        payload.actorId === null
          ? undefined
          : { id: payload.actorId, isAdmin: payload.actorIsAdmin },
      );
    },
  });
}

export function wireGrantClosing(
  ctx: BonusPluginContext,
  currentLifecycle: () => GrantLifecycleDeps | null,
) {
  const jobs = createCell<JobQueueAdapter | null>(null);
  registerExpiryWorker(ctx, currentLifecycle);
  registerForfeitWorker(ctx, currentLifecycle);

  const enqueueForfeit = async ({
    topic,
    userId,
    actorId,
    reason,
    initiatedBy,
  }: ForfeitTrigger) => {
    const queued = jobs.get();
    if (!queued) {
      throw new Error(`promo bonus forfeit for '${topic}' - job queue not bound yet`);
    }
    await queued.enqueue(
      FORFEIT_QUEUE,
      {
        userId,
        reason,
        actorId: initiatedBy === 'system' ? null : actorId,
        actorIsAdmin: initiatedBy === 'admin',
      },
      MONEY_JOB_RETRY,
    );
  };

  ctx.events.on('rg.self_exclusion.activated', ({ userId, actorId, initiatedBy }) =>
    enqueueForfeit({
      topic: 'rg.self_exclusion.activated',
      userId,
      actorId,
      reason: 'self_exclusion',
      initiatedBy,
    }),
  );
  ctx.events.on('rg.cooling_off.activated', ({ userId, actorId, initiatedBy }) =>
    enqueueForfeit({
      topic: 'rg.cooling_off.activated',
      userId,
      actorId,
      reason: 'cooling_off',
      initiatedBy,
    }),
  );
  ctx.events.on('player.account.closed', ({ userId, actorId }) =>
    enqueueForfeit({
      topic: 'player.account.closed',
      userId,
      actorId,
      reason: 'account_closed',
      initiatedBy: 'admin',
    }),
  );
  ctx.events.on('identity.user.deactivated', ({ userId, actorId }) =>
    enqueueForfeit({
      topic: 'identity.user.deactivated',
      userId,
      actorId,
      reason: 'account_deactivated',
      initiatedBy: 'admin',
    }),
  );

  return (bound: JobQueueAdapter) => {
    jobs.set(bound);
  };
}

export function scheduleGrantExpiry(jobs: JobQueueAdapter) {
  void jobs
    .schedule(EXPIRY_QUEUE, 'promo-bonus-expiry.cron', {}, { cron: EXPIRY_CRON })
    .catch((err: unknown) => bonusLogger.error({ err }, 'promo-bonus-expiry schedule failed'));
}
