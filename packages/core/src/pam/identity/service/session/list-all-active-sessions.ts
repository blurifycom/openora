import { gt, sql, eq, ilike, and, asc, desc, count } from 'drizzle-orm';
import type { PaginationOptions } from '@openora/core/contracts';
import { likeContains, pageToOffset } from '@openora/core/server';
import type { SessionSortBy, ActiveSessionItem } from '../../contract/index.js';
import { session, user } from '../../schema/index.js';
import { notIdledOut } from './not-idled-out.js';
import { toSessionItem } from './session.mappers.js';
import type { SessionDeps } from './session.types.js';

export async function listAllActiveSessions(
  deps: SessionDeps,
  {
    role,
    query,
    currentSessionId,
    page,
    limit,
    sortBy,
    sortOrder,
  }: PaginationOptions<
    { role?: string | undefined; query?: string | undefined; currentSessionId?: string },
    SessionSortBy
  >,
) {
  const db = deps.drizzle.db;
  const filters = [gt(session.expiresAt, sql`now()`), notIdledOut()];
  if (role) {
    filters.push(eq(user.role, role));
  }
  if (query) {
    filters.push(ilike(user.email, likeContains(query)));
  }
  const where = and(...filters);
  const dir = (sortOrder ?? 'desc') === 'asc' ? asc : desc;
  const col =
    sortBy === 'expiresAt'
      ? session.expiresAt
      : sortBy === 'updatedAt'
        ? session.updatedAt
        : session.createdAt;

  const [rows, [countRow]] = await Promise.all([
    db
      .select({ session, email: user.email, role: user.role })
      .from(session)
      .innerJoin(user, eq(session.userId, user.id))
      .where(where)
      .orderBy(dir(col))
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    db
      .select({ n: count() })
      .from(session)
      .innerJoin(user, eq(session.userId, user.id))
      .where(where),
  ]);

  return {
    items: rows.map(
      (row): ActiveSessionItem => ({
        ...toSessionItem(row.session, currentSessionId),
        userId: row.session.userId,
        email: row.email,
        role: row.role,
      }),
    ),
    total: Number(countRow?.n ?? 0),
    page,
    limit,
  };
}
