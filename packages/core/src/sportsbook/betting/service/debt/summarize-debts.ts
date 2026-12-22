import { eq, and, gt, sql, asc, lte } from 'drizzle-orm';
import { playerIdsOfUsers } from '@openora/core/contracts';
import { sumMoney } from '@openora/core/server';
import {
  type DebtsSummaryInput,
  type DebtsSummary,
  DEBTS_MAX_CURRENCIES,
} from '../../contract/index.js';
import { sportsbookPlayerDebt } from '../../schema/index.js';
import type { DebtsSummaryDeps } from './debt.types.js';
import { holdActiveSql } from './hold-active-sql.js';

export async function summarizeDebts(
  deps: DebtsSummaryDeps,
  { currency, largest }: DebtsSummaryInput,
): Promise<DebtsSummary> {
  const debt = sportsbookPlayerDebt;
  const inCurrency = currency ? eq(debt.currency, currency.toUpperCase()) : undefined;
  const open = and(eq(debt.status, 'open'), gt(debt.outstanding, '0'));
  const db = deps.drizzle.db;
  const ranked = db
    .select({
      currency: debt.currency,
      debtId: sql<string>`${debt.id}`.as('debt_id'),
      userId: sql<string>`${debt.userId}`.as('user_id'),
      outstanding: debt.outstanding,
      owed: debt.owed,
      collected: debt.collected,
      openSince: debt.createdAt,
      withdrawalsHeld: holdActiveSql.as('withdrawals_held'),
      rank: sql<number>`row_number() over (partition by ${debt.currency} order by ${debt.outstanding} desc, ${debt.id})`.as(
        'rank',
      ),
    })
    .from(debt)
    .where(and(open, inCurrency))
    .as('ranked');
  const [totals, largestRows] = await Promise.all([
    db
      .select({
        currency: debt.currency,
        openDebts: sql<number>`count(*) filter (where ${open})`.mapWith(Number),
        outstanding: sumMoney(debt.outstanding, open),
        owed: sumMoney(debt.owed),
        collected: sumMoney(debt.collected),
        writtenOff: sumMoney(debt.writtenOff),
      })
      .from(debt)
      .where(inCurrency)
      .groupBy(debt.currency)
      .orderBy(asc(debt.currency))
      .limit(DEBTS_MAX_CURRENCIES + 1),
    largest === 0
      ? Promise.resolve([])
      : db
          .select()
          .from(ranked)
          .where(lte(ranked.rank, largest))
          .orderBy(asc(ranked.currency), asc(ranked.rank)),
  ]);
  const playerIds = await playerIdsOfUsers(
    deps.identity,
    largestRows.map((entry) => entry.userId),
  );
  return {
    currencies: totals.slice(0, DEBTS_MAX_CURRENCIES).map((row) => ({
      ...row,
      largestOpen: largestRows
        .filter((entry) => entry.currency === row.currency)
        .map((entry) => ({
          debtId: entry.debtId,
          playerId: playerIds.get(entry.userId) ?? null,
          outstanding: entry.outstanding,
          owed: entry.owed,
          collected: entry.collected,
          openSince: new Date(entry.openSince).toISOString(),
          withdrawalsHeld: Boolean(entry.withdrawalsHeld),
        })),
    })),
    truncated: totals.length > DEBTS_MAX_CURRENCIES,
  };
}
