import { sql, eq, and, lt, gte, ne, desc, inArray } from 'drizzle-orm';
import type {
  WalletCurrencyTotal,
  WalletLastDeposit,
  User,
  WalletProviderTransaction,
} from '@openora/core/contracts';
import { sumInPivot } from '@openora/core/server';
import { walletTransaction, wallet } from '../../schema/index.js';
import { depositedAt } from '../shared/deposited-at.js';
import { type WalletReaderDeps, readerDb, pricedTotal } from './deps.js';

export async function getLifetimeDeposit(
  deps: WalletReaderDeps,
  userId: User['id'],
  tx?: unknown,
): Promise<string | null> {
  return sumInPivot(
    await getDepositsByCurrency(deps, userId, tx),
    deps.pivotCurrency,
    deps.exchangeRateReader,
    tx,
  );
}

export async function getDepositsByCurrency(
  deps: WalletReaderDeps,
  userId: User['id'],
  tx?: unknown,
): Promise<WalletCurrencyTotal[]> {
  return readerDb(deps, tx)
    .select({
      currency: walletTransaction.currency,
      total: sql<string>`coalesce(sum(${walletTransaction.amount}), 0)`,
    })
    .from(walletTransaction)
    .innerJoin(wallet, eq(walletTransaction.walletId, wallet.id))
    .where(
      and(
        eq(wallet.userId, userId),
        eq(walletTransaction.type, 'deposit'),
        eq(walletTransaction.status, 'completed'),
      ),
    )
    .groupBy(walletTransaction.currency);
}

export async function isFirstDeposit(
  deps: WalletReaderDeps,
  userId: User['id'],
  transactionId: WalletProviderTransaction['id'],
  tx?: unknown,
): Promise<boolean> {
  const [txn] = await readerDb(deps, tx)
    .select({ createdAt: walletTransaction.createdAt })
    .from(walletTransaction)
    .innerJoin(wallet, eq(walletTransaction.walletId, wallet.id))
    .where(
      and(
        eq(wallet.userId, userId),
        eq(walletTransaction.id, transactionId),
        eq(walletTransaction.type, 'deposit'),
        eq(walletTransaction.status, 'completed'),
      ),
    );
  if (!txn) {
    return false;
  }
  const [earlier] = await readerDb(deps, tx)
    .select({ id: walletTransaction.id })
    .from(walletTransaction)
    .innerJoin(wallet, eq(walletTransaction.walletId, wallet.id))
    .where(
      and(
        eq(wallet.userId, userId),
        eq(walletTransaction.type, 'deposit'),
        eq(walletTransaction.status, 'completed'),
        lt(walletTransaction.createdAt, txn.createdAt),
      ),
    )
    .limit(1);
  return !earlier;
}

async function createdAtOf(
  db: ReturnType<typeof readerDb>,
  transactionId: WalletProviderTransaction['id'],
): Promise<Date | undefined> {
  const [txn] = await db
    .select({ createdAt: walletTransaction.createdAt })
    .from(walletTransaction)
    .where(eq(walletTransaction.id, transactionId));
  return txn?.createdAt;
}

export async function hasQualifyingDeposit(
  deps: WalletReaderDeps,
  userId: User['id'],
  args: { currency: string; minAmount: string; before?: string },
  tx?: unknown,
): Promise<boolean> {
  const db = readerDb(deps, tx);
  const cutoff = args.before === undefined ? null : await createdAtOf(db, args.before);
  if (cutoff === undefined) {
    return false;
  }
  const [earlier] = await db
    .select({ id: walletTransaction.id })
    .from(walletTransaction)
    .innerJoin(wallet, eq(walletTransaction.walletId, wallet.id))
    .where(
      and(
        eq(wallet.userId, userId),
        eq(walletTransaction.type, 'deposit'),
        eq(walletTransaction.status, 'completed'),
        eq(walletTransaction.currency, args.currency),
        gte(walletTransaction.amount, args.minAmount),
        cutoff === null ? undefined : lt(walletTransaction.createdAt, cutoff),
        args.before === undefined ? undefined : ne(walletTransaction.id, args.before),
      ),
    )
    .limit(1);
  return earlier !== undefined;
}

export async function getLastDeposit(
  deps: WalletReaderDeps,
  userId: User['id'],
): Promise<WalletLastDeposit | null> {
  const [last] = await deps.drizzle.db
    .select({
      transactionId: walletTransaction.id,
      at: depositedAt().mapWith(walletTransaction.createdAt),
      amount: walletTransaction.amount,
      currency: walletTransaction.currency,
    })
    .from(walletTransaction)
    .innerJoin(wallet, eq(walletTransaction.walletId, wallet.id))
    .where(
      and(
        eq(wallet.userId, userId),
        eq(walletTransaction.type, 'deposit'),
        eq(walletTransaction.status, 'completed'),
      ),
    )
    .orderBy(desc(depositedAt()), desc(walletTransaction.id))
    .limit(1);
  if (!last) {
    return null;
  }
  const pivotAmount = await pricedTotal(deps, [{ currency: last.currency, total: last.amount }]);
  return { ...last, pivotAmount, pivotCurrency: deps.pivotCurrency };
}

export async function getLastDepositAts(
  deps: WalletReaderDeps,
  userIds: readonly string[],
): Promise<Map<string, Date>> {
  if (userIds.length === 0) {
    return new Map();
  }
  const rows = await deps.drizzle.db
    .select({
      userId: wallet.userId,
      at: sql<Date>`max(${depositedAt()})`.mapWith(walletTransaction.createdAt),
    })
    .from(walletTransaction)
    .innerJoin(wallet, eq(walletTransaction.walletId, wallet.id))
    .where(
      and(
        inArray(wallet.userId, [...userIds]),
        eq(walletTransaction.type, 'deposit'),
        eq(walletTransaction.status, 'completed'),
      ),
    )
    .groupBy(wallet.userId);
  return new Map(rows.map((row) => [row.userId, row.at]));
}
