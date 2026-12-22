import { eq, and, or, isNull, lt, sql, count, gte } from 'drizzle-orm';
import { type User, type Player, isoDay } from '@openora/core/contracts';
import { player } from '@openora/core/pam/schema/profile';
import { createLogger, withAdvisoryXactLock, sumInPivot } from '@openora/core/server';
import type { PlayerDeps } from './list-players.service.js';

const logger = createLogger('player-management');

export async function refreshTotalDeposits(deps: PlayerDeps, userId: User['id']): Promise<boolean> {
  return deps.drizzle.db.transaction((tx) =>
    withAdvisoryXactLock(tx, `player_total_deposits:${userId}`, async () => {
      const [current] = await tx
        .select({ id: player.id, currency: player.currency })
        .from(player)
        .where(eq(player.userId, userId));
      if (!current) {
        return true;
      }
      const depositsByCurrency = await deps.walletReader.getDepositsByCurrency(userId, tx);
      const totalDeposits = await sumInPivot(depositsByCurrency, current.currency, deps.rates, tx);
      if (totalDeposits === null) {
        logger.warn(
          { userId },
          'refreshTotalDeposits: could not price every deposit currency, keeping the stored total',
        );
        return false;
      }
      await tx.update(player).set({ totalDeposits }).where(eq(player.id, current.id));
      return true;
    }),
  );
}

export async function touchLastSeen(deps: PlayerDeps, userId: Player['userId']): Promise<void> {
  await deps.drizzle.db
    .update(player)
    .set({ lastSeenAt: new Date() })
    .where(
      and(
        eq(player.userId, userId),
        or(isNull(player.lastSeenAt), lt(player.lastSeenAt, sql`now() - interval '1 minute'`)),
      ),
    );
}

export async function countActiveSince(deps: PlayerDeps, since: Date): Promise<number> {
  const [row] = await deps.drizzle.db
    .select({ value: count() })
    .from(player)
    .where(gte(player.lastSeenAt, since));
  return row?.value ?? 0;
}

export async function getPlayerRegistrationsOverTime(deps: PlayerDeps, days = 30) {
  const since = new Date();
  since.setUTCHours(0, 0, 0, 0);
  since.setUTCDate(since.getUTCDate() - (days - 1));
  const dayKey = sql<string>`to_char(date_trunc('day', ${player.createdAt}), 'YYYY-MM-DD')`;
  const rows = await deps.drizzle.db
    .select({ date: dayKey, n: count() })
    .from(player)
    .where(gte(player.createdAt, since))
    .groupBy(dayKey);
  const countByDay = new Map(rows.map((r) => [r.date, Number(r.n)]));
  return Array.from({ length: days }, (_, i) => {
    const d = new Date(since);
    d.setUTCDate(since.getUTCDate() + i);
    const date = isoDay(d);
    return { date, count: countByDay.get(date) ?? 0 };
  });
}

export async function getPlayerCounts(deps: PlayerDeps) {
  const weekAgo = new Date();
  weekAgo.setUTCDate(weekAgo.getUTCDate() - 7);
  const db = deps.drizzle.db;
  const [total, active, newLastWeek, selfExcluded] = await Promise.all([
    db
      .select({ n: count() })
      .from(player)
      .then(([r]) => Number(r?.n ?? 0)),
    db
      .select({ n: count() })
      .from(player)
      .where(eq(player.status, 'active'))
      .then(([r]) => Number(r?.n ?? 0)),
    db
      .select({ n: count() })
      .from(player)
      .where(gte(player.createdAt, weekAgo))
      .then(([r]) => Number(r?.n ?? 0)),
    db
      .select({ n: count() })
      .from(player)
      .where(eq(player.status, 'self_excluded'))
      .then(([r]) => Number(r?.n ?? 0)),
  ]);
  return { total, active, newLastWeek, selfExcluded };
}
