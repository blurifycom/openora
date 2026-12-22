import * as z from 'zod';
import { and, eq, sql, type SQL, gt } from 'drizzle-orm';
import { queue, type User } from '@openora/core/contracts';
import { moneyScaleBy, type DrizzleDb, moneyAdd, foldAsync, walkPages } from '@openora/core/server';
import { walletTurnoverEntry, walletTurnover } from '../../schema/index.js';
import { type WalletTurnoverDeps, turnoverOn } from './deps.js';
import { readTurnoverRow, lockTurnoverRow, writeTurnoverRow } from './lock-turnover-row.js';
import type { PendingRates } from './turnover.types.js';

const PRICING_PAGE = 500;

export const TURNOVER_PRICING_QUEUE = queue('wallet-turnover-pricing');

export const TurnoverPricingJobSchema = z.object({});

const rateKey = (currency: string, pivotCurrency: string): string =>
  `${currency.toUpperCase()}>${pivotCurrency}`;

export async function price(
  deps: WalletTurnoverDeps,
  {
    amount,
    currency,
    pivotCurrency,
    tx,
  }: {
    amount: string;
    currency: string;
    pivotCurrency: string;
    tx: unknown;
  },
): Promise<string | null> {
  const rate = await rateTo(deps, currency, pivotCurrency, tx);
  return rate === null ? null : moneyScaleBy(amount, rate);
}

async function rateTo(
  deps: WalletTurnoverDeps,
  currency: string,
  pivotCurrency: string,
  tx: unknown,
): Promise<string | null> {
  if (currency.toUpperCase() === pivotCurrency) {
    return '1';
  }
  return (await deps.deps.rates?.getRate(currency, pivotCurrency, tx))?.rate ?? null;
}

async function pricePending(
  deps: WalletTurnoverDeps,
  tx: unknown,
  userId: User['id'],
  rates?: PendingRates,
): Promise<number> {
  const db = tx as DrizzleDb;
  const current = await readTurnoverRow(db, userId);
  if (!current) {
    return 0;
  }
  const pending = await db
    .select()
    .from(walletTurnoverEntry)
    .where(and(eq(walletTurnoverEntry.userId, userId), eq(walletTurnoverEntry.status, 'pending')))
    .orderBy(walletTurnoverEntry.id);
  const known = new Map<string, string | null>(rates);
  for (const { currency } of pending) {
    const key = rateKey(currency, current.pivotCurrency);
    if (!known.has(key)) {
      known.set(key, rates ? null : await rateTo(deps, currency, current.pivotCurrency, db));
    }
  }
  const quotes = pending.flatMap((entry) => {
    const rate = known.get(rateKey(entry.currency, current.pivotCurrency));
    if (rate === null || rate === undefined) {
      return [];
    }
    const pivotValue = moneyScaleBy(entry.amount, rate);
    return [{ id: entry.id, pivotValue, required: moneyScaleBy(pivotValue, entry.multiplier) }];
  });
  if (quotes.length === 0) {
    return 0;
  }
  const row = await lockTurnoverRow(db, userId);
  if (!row) {
    return 0;
  }
  const values = sql.join(
    quotes.map(
      ({ id, pivotValue, required }) =>
        sql`(${id}::uuid, ${pivotValue}::numeric, ${required}::numeric)`,
    ),
    sql`, `,
  );
  const { rows: priced } = await db.execute<{ required: string }>(sql`
      update ${walletTurnoverEntry}
      set status = 'counted', pivot_value = v.pivot_value, required = v.required, priced_at = now()
      from (values ${values}) as v(id, pivot_value, required)
      where ${walletTurnoverEntry.id} = v.id and ${walletTurnoverEntry.status} = 'pending'
      returning ${walletTurnoverEntry.required} as required`);
  if (priced.length > 0) {
    await writeTurnoverRow(deps, db, row, {
      required: priced.reduce((sum, entry) => moneyAdd(sum, entry.required), row.required),
      pendingCount: Math.max(row.pendingCount - priced.length, 0),
    });
  }
  return priced.length;
}

export async function pricePendingNow(deps: WalletTurnoverDeps, userId: User['id']): Promise<void> {
  if (!turnoverOn(deps)) {
    return;
  }
  const row = await readTurnoverRow(deps.deps.drizzle.db, userId);
  if (!row || row.pendingCount === 0) {
    return;
  }
  await deps.deps.drizzle.db.transaction((tx) => pricePending(deps, tx, userId));
}

export async function priceAllPending(deps: WalletTurnoverDeps): Promise<void> {
  if (!turnoverOn(deps) || !deps.deps.rates) {
    return;
  }
  const db = deps.deps.drizzle.db;
  const pairs = await db
    .selectDistinct({
      currency: walletTurnoverEntry.currency,
      pivotCurrency: walletTurnover.pivotCurrency,
    })
    .from(walletTurnoverEntry)
    .innerJoin(walletTurnover, eq(walletTurnover.userId, walletTurnoverEntry.userId))
    .where(eq(walletTurnoverEntry.status, 'pending'));
  const { rates, priceable } = await quotePairs(deps, db, pairs);
  if (priceable.length === 0) {
    return;
  }
  const pages = walkPages({
    read: (after: User['id'] | null) => readPricingUsers(db, priceable, after),
    next: (users) => (users.length < PRICING_PAGE ? null : users.at(-1)?.userId),
  });
  for await (const users of pages) {
    for (const { userId } of users) {
      try {
        await db.transaction((tx) => pricePending(deps, tx, userId, rates));
      } catch (error) {
        deps.logger.error(
          { userId, error: error instanceof Error ? error.name : typeof error },
          'turnover pricing failed for a player',
        );
      }
    }
  }
}

function quotePairs(
  deps: WalletTurnoverDeps,
  db: DrizzleDb,
  pairs: readonly { currency: string; pivotCurrency: string }[],
) {
  return foldAsync(pairs, {
    seed: { rates: new Map<string, string>(), priceable: Array<SQL>() },
    step: async (quoted, { currency, pivotCurrency }) => {
      const rate = await rateTo(deps, currency, pivotCurrency, db);
      return rate === null
        ? quoted
        : {
            rates: new Map([...quoted.rates, [rateKey(currency, pivotCurrency), rate]]),
            priceable: [...quoted.priceable, sql`(${currency}, ${pivotCurrency})`],
          };
    },
  });
}

function readPricingUsers(db: DrizzleDb, priceable: readonly SQL[], after: User['id'] | null) {
  return db
    .selectDistinct({ userId: walletTurnoverEntry.userId })
    .from(walletTurnoverEntry)
    .innerJoin(walletTurnover, eq(walletTurnover.userId, walletTurnoverEntry.userId))
    .where(
      and(
        eq(walletTurnoverEntry.status, 'pending'),
        sql`(${walletTurnoverEntry.currency}, ${walletTurnover.pivotCurrency}) in (${sql.join([...priceable], sql`, `)})`,
        after === null ? undefined : gt(walletTurnoverEntry.userId, after),
      ),
    )
    .orderBy(walletTurnoverEntry.userId)
    .limit(PRICING_PAGE);
}
