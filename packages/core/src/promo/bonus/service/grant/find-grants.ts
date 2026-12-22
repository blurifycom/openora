import { LIVE_STATUSES } from '../shared/is-live-grant-in.js';
import { and, inArray, sql, eq, gte, lte, asc, desc, count } from 'drizzle-orm';
import { userIdOfPlayer, dayStart, dayEnd, DAY_MS, withPlayerIds } from '@openora/core/contracts';
import type { GrantsFindInput, GrantsFind } from '../../contract/index.js';
import { promoGrant } from '../../schema/index.js';
import type { GrantReaderDeps } from '../shared/deps.js';

const grant = promoGrant;

export async function findGrants(
  deps: GrantReaderDeps,
  {
    status,
    source,
    playerId,
    currency,
    activatedFrom,
    activatedTo,
    expiringWithinDays,
    limit,
  }: GrantsFindInput,
  now = new Date(),
): Promise<GrantsFind> {
  const db = deps.drizzle.db;
  const playerUserId = playerId ? await userIdOfPlayer(deps.identity, playerId) : null;
  const where = and(
    status?.length ? inArray(grant.status, status) : undefined,
    source?.length ? inArray(grant.source, source) : undefined,
    playerId ? (playerUserId === null ? sql`false` : eq(grant.userId, playerUserId)) : undefined,
    currency ? eq(grant.currency, currency.toUpperCase()) : undefined,
    activatedFrom ? gte(grant.activatedAt, dayStart(activatedFrom)) : undefined,
    activatedTo ? lte(grant.activatedAt, dayEnd(activatedTo)) : undefined,
    ...(expiringWithinDays
      ? [
          inArray(grant.status, [...LIVE_STATUSES]),
          gte(grant.expiresAt, now),
          lte(grant.expiresAt, new Date(now.getTime() + expiringWithinDays * DAY_MS)),
        ]
      : []),
  );
  const order = expiringWithinDays
    ? [asc(grant.expiresAt), asc(grant.id)]
    : [desc(grant.createdAt), desc(grant.id)];
  const [rows, totals] = await Promise.all([
    db
      .select({
        grantId: grant.id,
        userId: grant.userId,
        status: grant.status,
        source: grant.source,
        currency: grant.currency,
        grantedAmount: grant.grantedAmount,
        bonusBalance: grant.bonusBalance,
        wageringRequired: grant.wageringRequired,
        wageringProgress: grant.wageringProgress,
        activatedAt: grant.activatedAt,
        expiresAt: grant.expiresAt,
        closedAt: grant.closedAt,
        forfeitReason: grant.forfeitReason,
      })
      .from(grant)
      .where(where)
      .orderBy(...order)
      .limit(limit + 1),
    db.select({ total: count() }).from(grant).where(where),
  ]);
  return {
    total: totals[0]?.total ?? 0,
    truncated: rows.length > limit,
    grants: (await withPlayerIds(deps.identity, rows.slice(0, limit))).map((row) => ({
      ...row,
      activatedAt: row.activatedAt?.toISOString() ?? null,
      expiresAt: row.expiresAt.toISOString(),
      closedAt: row.closedAt?.toISOString() ?? null,
    })),
  };
}
