import { and, isNull, gt, asc } from 'drizzle-orm';
import { LedgerProjectionStaleError, type User } from '@openora/core/contracts';
import { mapConcurrent } from '@openora/core/server';
import { SPORTSBOOK_RECONCILE_BATCH } from '../../contract/index.js';
import { sportsbookSession } from '../../schema/index.js';
import { logger } from './logger.js';
import { revokeSportsbookSessions } from './revoke-sportsbook-sessions.js';
import { PROVIDER_REVOKE_CONCURRENCY } from './revoke-at-provider.js';
import type { SportsbookSessionDeps } from './session.types.js';

export async function revokeIneligibleSessions(
  deps: SportsbookSessionDeps,
  now = new Date(),
): Promise<number> {
  let revoked = 0;
  let stale: LedgerProjectionStaleError | undefined;
  let after: User['id'] | undefined;
  for (;;) {
    const page = await deps.drizzle.db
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
    await mapConcurrent(page, PROVIDER_REVOKE_CONCURRENCY, async ({ userId }) => {
      const refusal = await deps.playEligibility.checkPlay(userId).catch((err: unknown) => {
        if (err instanceof LedgerProjectionStaleError) {
          stale = err;
          return null;
        }
        throw err;
      });
      if (refusal === null) {
        return;
      }
      revoked += 1;
      await revokeSportsbookSessions(deps, userId, 'reconcile').catch((err: unknown) =>
        logger.warn({ err, userId }, 'sportsbook: revoke of an ineligible player failed'),
      );
    });
    if (page.length < SPORTSBOOK_RECONCILE_BATCH) {
      if (stale) {
        logger.warn(
          { revoked },
          'sportsbook: ineligible sweep finished on a stale play eligibility projection',
        );
        throw stale;
      }
      return revoked;
    }
    after = page.at(-1)?.userId;
  }
}
