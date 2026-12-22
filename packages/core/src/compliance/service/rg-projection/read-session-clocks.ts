import { sql, and, gt, asc, eq, inArray, type SQLWrapper } from 'drizzle-orm';
import type { RgLimitsSnapshot, User } from '@openora/core/contracts';
import { session } from '@openora/core/pam/schema/identity';
import { userLimit, rgLimitVersion } from '../../schema/index.js';
import type { RgProjectionDb, RgLimitsPageRequest } from './rg-projection.types.js';

export type ProjectedSession = NonNullable<RgLimitsSnapshot['session']>;

export type SessionRow = ProjectedSession & { userId: User['id'] };

export const sessionLimitRow = sql`${userLimit.type} = 'session' and ${userLimit.period} = 'session'
  and ${userLimit.minutes} is not null`;

export function sessionLimitHolders(db: RgProjectionDb, { after, limit }: RgLimitsPageRequest) {
  return db
    .selectDistinct({ userId: userLimit.userId })
    .from(userLimit)
    .where(and(sessionLimitRow, after === null ? undefined : gt(userLimit.userId, after)))
    .orderBy(asc(userLimit.userId))
    .limit(limit);
}

export async function readSessionClocks(
  db: RgProjectionDb,
  userIds: readonly User['id'][],
): Promise<SessionRow[]> {
  if (userIds.length === 0) {
    return [];
  }
  const rows = await db
    .selectDistinctOn([userLimit.userId], {
      userId: userLimit.userId,
      limitId: userLimit.id,
      minutes: userLimit.minutes,
      startedAt: rgLimitVersion.sessionStartedAt,
      endsAt: rgLimitVersion.sessionEndsAt,
    })
    .from(userLimit)
    .leftJoin(rgLimitVersion, eq(rgLimitVersion.userId, userLimit.userId))
    .where(and(inArray(userLimit.userId, [...userIds]), sessionLimitRow))
    .orderBy(userLimit.userId, asc(userLimit.minutes), asc(userLimit.id));
  return rows.flatMap(({ userId, limitId, minutes, startedAt, endsAt }) =>
    minutes === null
      ? []
      : [
          {
            userId,
            limitId,
            minutes,
            startedAt: startedAt?.toISOString() ?? null,
            endsAt: endsAt?.toISOString() ?? null,
          },
        ],
  );
}

const sessionLimitHeld = (userId: User['id'] | SQLWrapper) => sql`exists (
  select 1 from ${userLimit} where ${userLimit.userId} = ${userId} and ${sessionLimitRow})`;

export const activeSessionsOf = (userId: User['id'] | SQLWrapper) => sql`from ${session}
  where ${session.userId} = ${userId} and ${session.expiresAt} > now()`;

export const activeSignInOf = (userId: User['id'] | SQLWrapper) => sql<Date | null>`(
  select max(${session.createdAt}) ${activeSessionsOf(userId)} and ${sessionLimitHeld(userId)})`;

export const activeUntilOf = (userId: User['id'] | SQLWrapper) => sql<Date | null>`(
  select max(${session.expiresAt}) ${activeSessionsOf(userId)} and ${sessionLimitHeld(userId)})`;
