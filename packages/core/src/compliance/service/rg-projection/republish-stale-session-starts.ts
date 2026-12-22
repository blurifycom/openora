import { and, isNotNull, gt, asc, eq, isNull, sql, type SQLWrapper } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import type { DrizzleDb } from '@openora/core/server';
import { rgLimitVersion, userLimit } from '../../schema/index.js';
import { createRgLimitsPublisher } from './create-rg-limits-publisher.js';
import {
  sessionLimitRow,
  activeSessionsOf,
  sessionLimitHolders,
  activeSignInOf,
  activeUntilOf,
} from './read-session-clocks.js';
import { republishCounted } from './republish-rg-limits.js';
import type { RgLimitsPageRequest } from './rg-projection.types.js';

function recordedStarts(db: DrizzleDb, { after, limit }: RgLimitsPageRequest) {
  return db
    .select({ userId: rgLimitVersion.userId })
    .from(rgLimitVersion)
    .where(
      and(
        isNotNull(rgLimitVersion.sessionStartedAt),
        after === null ? undefined : gt(rgLimitVersion.userId, after),
      ),
    )
    .orderBy(asc(rgLimitVersion.userId))
    .limit(limit);
}

function unstartedSignedIn(db: DrizzleDb, { after, limit }: RgLimitsPageRequest) {
  return db
    .selectDistinct({ userId: userLimit.userId })
    .from(userLimit)
    .leftJoin(rgLimitVersion, eq(rgLimitVersion.userId, userLimit.userId))
    .where(
      and(
        sessionLimitRow,
        isNull(rgLimitVersion.sessionStartedAt),
        sql`exists (select 1 ${activeSessionsOf(userLimit.userId)})`,
        after === null ? undefined : gt(userLimit.userId, after),
      ),
    )
    .orderBy(asc(userLimit.userId))
    .limit(limit);
}

const SESSION_END_RENEWAL_WINDOW = sql`interval '1 day'`;

const endMovedSql = (recorded: SQLWrapper, active: SQLWrapper) => sql`(
  ${recorded} is distinct from ${active} and (
    ${active} is null or ${recorded} is null or ${recorded} > ${active}
    or ${recorded} < now() + ${SESSION_END_RENEWAL_WINDOW}))`;

function staleSessionStarts(
  db: DrizzleDb,
  candidatePage: typeof sessionLimitHolders | typeof recordedStarts | typeof unstartedSignedIn,
  page: RgLimitsPageRequest,
) {
  const candidates = candidatePage(db, page).as('candidates');
  return db
    .select({
      userId: candidates.userId,
      stale: sql<boolean>`${rgLimitVersion.sessionStartedAt} is distinct from ${activeSignInOf(candidates.userId)}
        or ${endMovedSql(rgLimitVersion.sessionEndsAt, activeUntilOf(candidates.userId))}`,
    })
    .from(candidates)
    .leftJoin(rgLimitVersion, eq(rgLimitVersion.userId, candidates.userId))
    .orderBy(asc(candidates.userId));
}

export async function republishStaleSessionStarts(
  db: DrizzleDb,
  {
    publisher,
    batchSize,
    recentOnly,
    signal,
  }: {
    publisher: ReturnType<typeof createRgLimitsPublisher>;
    batchSize: number;
    recentOnly: boolean;
    signal: AbortSignal | undefined;
  },
): Promise<number> {
  const sources = recentOnly ? [recordedStarts, unstartedSignedIn] : [sessionLimitHolders];
  let republished = 0;
  for (const source of sources) {
    let after: User['id'] | null = null;
    for (;;) {
      signal?.throwIfAborted();
      const rows = await staleSessionStarts(db, source, { after, limit: batchSize });
      republished += await republishCounted(
        db,
        publisher,
        rows.filter((row) => row.stale).map((row) => row.userId),
      );
      if (rows.length < batchSize) {
        break;
      }
      after = rows.at(-1)?.userId ?? null;
    }
  }
  return republished;
}
