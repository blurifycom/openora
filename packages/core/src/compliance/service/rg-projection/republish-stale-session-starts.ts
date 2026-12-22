import { and, isNotNull, gt, asc, eq, isNull, sql, type SQLWrapper } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { foldAsync, walkPages, type DrizzleDb } from '@openora/core/server';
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

type CandidatePage = typeof sessionLimitHolders | typeof recordedStarts | typeof unstartedSignedIn;

function staleSessionStarts(
  db: DrizzleDb,
  candidatePage: CandidatePage,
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
  const sources: CandidatePage[] = recentOnly
    ? [recordedStarts, unstartedSignedIn]
    : [sessionLimitHolders];
  const stalePages = (source: CandidatePage) =>
    walkPages({
      read: async (after: User['id'] | null) => {
        signal?.throwIfAborted();
        return staleSessionStarts(db, source, { after, limit: batchSize });
      },
      next: (rows) => (rows.length < batchSize ? null : rows.at(-1)?.userId),
    });
  return foldAsync(sources, {
    seed: 0,
    step: (republished, source) =>
      foldAsync(stalePages(source), {
        seed: republished,
        step: async (count, rows) => {
          const stale = rows.filter((row) => row.stale).map((row) => row.userId);
          return count + (await republishCounted(db, publisher, stale));
        },
      }),
  });
}
