import { and, eq, gt, sql, asc, desc, count } from 'drizzle-orm';
import type { PaginationOptions, User } from '@openora/core/contracts';
import { pageToOffset } from '@openora/core/server';
import type { SessionSortBy } from '../../contract/index.js';
import { type Session, session, user } from '../../schema/index.js';
import { notIdledOut } from './not-idled-out.js';
import { toSessionItem } from './session.mappers.js';
import type { SessionDeps } from './session.types.js';

export async function listSessions(
  deps: SessionDeps,
  {
    userId,
    currentSessionId,
    activeOnly,
    page,
    limit,
    sortBy,
    sortOrder,
  }: PaginationOptions<
    { userId: User['id']; currentSessionId?: Session['id']; activeOnly?: boolean },
    SessionSortBy
  >,
) {
  const where = activeOnly
    ? and(eq(session.userId, userId), gt(session.expiresAt, sql`now()`), notIdledOut())
    : eq(session.userId, userId);
  const db = deps.drizzle.db;
  const activeFirst = sql<number>`CASE WHEN ${session.expiresAt} > NOW() THEN 0 ELSE 1 END`;
  const dir = (sortOrder ?? 'desc') === 'asc' ? asc : desc;
  const col =
    sortBy === 'expiresAt'
      ? session.expiresAt
      : sortBy === 'updatedAt'
        ? session.updatedAt
        : session.createdAt;
  const [rows, [{ n }]] = await Promise.all([
    db
      .select({ session })
      .from(session)
      .innerJoin(user, eq(session.userId, user.id))
      .where(where)
      .orderBy(...(sortBy ? [dir(col)] : [activeFirst, dir(col)]))
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    db
      .select({ n: count() })
      .from(session)
      .innerJoin(user, eq(session.userId, user.id))
      .where(where),
  ]);
  return {
    items: rows.map((row) => toSessionItem(row.session, currentSessionId)),
    total: Number(n),
    page,
    limit,
  };
}
