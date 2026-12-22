import { and, eq, isNotNull, ne, sql, type SQL } from 'drizzle-orm';
import { alias, type PgColumn } from 'drizzle-orm/pg-core';
import {
  UNCLASSIFIED_PRODUCT,
  type FinancialSummaryQuery,
  type ProductRevenue,
} from '@openora/core/contracts';
import { MONEY_ZERO, moneyAdd, moneySubtract, type DrizzleService } from '@openora/core/server';
import { game, gameRound, ledgerGame } from '@openora/core/casino/schema/gaming';
import { sportsbookBet, sportsbookBetTransaction } from '@openora/core/sportsbook/schema/betting';
import { COMPLETED_STATUS } from './ggr-total.js';
import { inRange } from './in-range.js';

type RevenueEntry = Pick<ProductRevenue, 'product' | 'currency' | 'stakes' | 'payouts'>;

const total = (column: PgColumn | SQL) => sql<string>`coalesce(sum(${column}), 0)`;

export async function productRevenue(
  drizzle: DrizzleService,
  hasSportsbookLedger: () => Promise<boolean>,
  query: FinancialSummaryQuery,
): Promise<ProductRevenue[]> {
  const sportsbook = await hasSportsbookLedger();
  const book = <T>(read: () => Promise<T[]>) => (sportsbook ? read() : []);
  const [rounds, bookStakes, bookPayouts, bookReversals] = await Promise.all([
    roundRevenue(drizzle, sportsbook, query),
    book(() => sportsbookStakes(drizzle, query)),
    book(() => sportsbookPayouts(drizzle, query)),
    book(() => sportsbookReversals(drizzle, query)),
  ]);
  const bookEntry = (currency: string, stakes: string, payouts: string): RevenueEntry => ({
    product: 'sportsbook',
    currency,
    stakes,
    payouts,
  });
  return sumByProduct([
    ...rounds,
    ...bookStakes.map((r) => bookEntry(r.currency, r.amount, MONEY_ZERO)),
    ...bookPayouts.map((r) => bookEntry(r.currency, MONEY_ZERO, r.amount)),
    ...bookReversals.map((r) =>
      bookEntry(r.currency, MONEY_ZERO, moneySubtract(MONEY_ZERO, r.amount)),
    ),
  ]);
}

function sumByProduct(entries: readonly RevenueEntry[]): ProductRevenue[] {
  const rows = entries.reduce((byKey, { product, currency, stakes, payouts }) => {
    const key = `${product}:${currency}`;
    const row = byKey.get(key);
    const summedStakes = moneyAdd(row?.stakes ?? MONEY_ZERO, stakes);
    const summedPayouts = moneyAdd(row?.payouts ?? MONEY_ZERO, payouts);
    return byKey.set(key, {
      product,
      currency,
      stakes: summedStakes,
      payouts: summedPayouts,
      ggr: moneySubtract(summedStakes, summedPayouts),
    });
  }, new Map<string, ProductRevenue>());
  return [...rows.values()].toSorted(
    (a, b) => a.product.localeCompare(b.product) || a.currency.localeCompare(b.currency),
  );
}

function roundRevenue(drizzle: DrizzleService, sportsbook: boolean, query: FinancialSummaryQuery) {
  const product = sql<
    ProductRevenue['product']
  >`coalesce(${ledgerGame.gameType}::text, ${game.gameType}::text, ${sql.raw(`'${UNCLASSIFIED_PRODUCT}'`)})`;
  return drizzle.db
    .select({
      product,
      currency: gameRound.currency,
      stakes: total(gameRound.betAmount),
      payouts: total(gameRound.winAmount),
    })
    .from(gameRound)
    .leftJoin(ledgerGame, eq(ledgerGame.gameId, gameRound.gameId))
    .leftJoin(game, eq(game.id, gameRound.gameId))
    .where(
      and(
        eq(gameRound.status, COMPLETED_STATUS),
        ...(sportsbook ? [ne(product, 'sportsbook')] : []),
        ...inRange(gameRound.startedAt, gameRound.currency, query),
      ),
    )
    .groupBy(product, gameRound.currency);
}

function sportsbookStakes(drizzle: DrizzleService, query: FinancialSummaryQuery) {
  const bet = sportsbookBet;
  return drizzle.db
    .select({ currency: bet.currency, amount: total(bet.cashStake) })
    .from(bet)
    .where(and(isNotNull(bet.acceptedAt), ...inRange(bet.acceptedAt, bet.currency, query)))
    .groupBy(bet.currency);
}

function sportsbookPayouts(drizzle: DrizzleService, query: FinancialSummaryQuery) {
  const bet = sportsbookBet;
  const tx = sportsbookBetTransaction;
  return drizzle.db
    .select({ currency: bet.currency, amount: total(tx.amount) })
    .from(tx)
    .innerJoin(bet, eq(bet.id, tx.betId))
    .where(and(eq(tx.kind, 'settle'), ...inRange(tx.createdAt, bet.currency, query)))
    .groupBy(bet.currency);
}

function sportsbookReversals(drizzle: DrizzleService, query: FinancialSummaryQuery) {
  const bet = sportsbookBet;
  const tx = sportsbookBetTransaction;
  const prior = alias(sportsbookBetTransaction, 'prior_settle');
  return drizzle.db
    .select({ currency: bet.currency, amount: total(prior.amount) })
    .from(tx)
    .innerJoin(bet, eq(bet.id, tx.betId))
    .innerJoin(
      prior,
      and(
        eq(prior.betId, tx.betId),
        eq(prior.kind, 'settle'),
        eq(prior.betVersion, sql`${tx.betVersion} - 1`),
      ),
    )
    .where(and(eq(tx.kind, 'reopen'), ...inRange(tx.createdAt, bet.currency, query)))
    .groupBy(bet.currency);
}
