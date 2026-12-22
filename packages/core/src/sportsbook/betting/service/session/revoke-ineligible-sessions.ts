import { and, isNull, gt, asc } from 'drizzle-orm';
import { LedgerProjectionStaleError, type User } from '@openora/core/contracts';
import { mapConcurrent, foldAsync, walkPages } from '@openora/core/server';
import { SPORTSBOOK_RECONCILE_BATCH } from '../../contract/index.js';
import { sportsbookSession } from '../../schema/index.js';
import { logger } from './logger.js';
import { revokeSportsbookSessions } from './revoke-sportsbook-sessions.js';
import { PROVIDER_REVOKE_CONCURRENCY } from './revoke-at-provider.js';
import type { SportsbookSessionDeps } from './session.types.js';

type Sweep = { revoked: number; stale: LedgerProjectionStaleError | undefined };

function readSessionHolders(deps: SportsbookSessionDeps, now: Date, after: User['id'] | null) {
  return deps.drizzle.db
    .selectDistinct({ userId: sportsbookSession.userId })
    .from(sportsbookSession)
    .where(
      and(
        isNull(sportsbookSession.revokedAt),
        gt(sportsbookSession.expiresAt, now),
        after ? gt(sportsbookSession.userId, after) : undefined,
      ),
    )
    .orderBy(asc(sportsbookSession.userId))
    .limit(SPORTSBOOK_RECONCILE_BATCH);
}

async function revokeIfIneligible(deps: SportsbookSessionDeps, userId: User['id']): Promise<Sweep> {
  try {
    if ((await deps.playEligibility.checkPlay(userId)) === null) {
      return { revoked: 0, stale: undefined };
    }
  } catch (err) {
    if (err instanceof LedgerProjectionStaleError) {
      return { revoked: 0, stale: err };
    }
    throw err;
  }
  await revokeSportsbookSessions(deps, userId, 'reconcile').catch((err: unknown) =>
    logger.warn({ err, userId }, 'sportsbook: revoke of an ineligible player failed'),
  );
  return { revoked: 1, stale: undefined };
}

export async function revokeIneligibleSessions(
  deps: SportsbookSessionDeps,
  now = new Date(),
): Promise<number> {
  const pages = walkPages({
    read: (after: User['id'] | null) => readSessionHolders(deps, now, after),
    next: (page) => (page.length < SPORTSBOOK_RECONCILE_BATCH ? null : page.at(-1)?.userId),
  });
  const { revoked, stale } = await foldAsync(pages, {
    seed: { revoked: 0, stale: undefined } as Sweep,
    step: async (sweep, page) => {
      const results = await mapConcurrent(page, PROVIDER_REVOKE_CONCURRENCY, ({ userId }) =>
        revokeIfIneligible(deps, userId),
      );
      return results.reduce(
        (total, result) => ({
          revoked: total.revoked + result.revoked,
          stale: result.stale ?? total.stale,
        }),
        sweep,
      );
    },
  });
  if (stale) {
    logger.warn(
      { revoked },
      'sportsbook: ineligible sweep finished on a stale play eligibility projection',
    );
    throw stale;
  }
  return revoked;
}
