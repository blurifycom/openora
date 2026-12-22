import { sql, and, eq } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { type DrizzleDb, MONEY_ZERO } from '@openora/core/server';
import { type Wallet, walletBalance, wallet } from '../../schema/index.js';
import { balanceKey } from './balance-key.js';

const DEFAULT_WALLET_CURRENCY = 'USD';

export async function collectWalletBalance(
  txn: DrizzleDb,
  walletId: Wallet['id'],
  currency: string,
  amount: string,
): Promise<{ balance: string; collected: string } | undefined> {
  const key = balanceKey(currency);
  const result = await txn.execute<{ balance: string; collected: string }>(sql`
    with held as (
      select amount from ${walletBalance}
      where ${walletBalance.walletId} = ${walletId} and ${walletBalance.currency} = ${key}
      for update
    )
    update ${walletBalance} wb
    set amount = wb.amount - least(held.amount, ${amount}::numeric), updated_at = now()
    from held
    where wb.wallet_id = ${walletId} and wb.currency = ${key} and held.amount > 0
    returning wb.amount::text as balance, least(held.amount, ${amount}::numeric)::text as collected
  `);
  return result.rows[0];
}

export async function readWalletBalance(
  txn: DrizzleDb,
  walletId: Wallet['id'],
  currency: string,
): Promise<string> {
  const [row] = await txn
    .select({ amount: walletBalance.amount })
    .from(walletBalance)
    .where(
      and(eq(walletBalance.walletId, walletId), eq(walletBalance.currency, balanceKey(currency))),
    );
  return row?.amount ?? MONEY_ZERO;
}

export async function readWalletBalanceForUpdate(
  txn: DrizzleDb,
  walletId: Wallet['id'],
  currency: string,
): Promise<string> {
  const [row] = await txn
    .select({ amount: walletBalance.amount })
    .from(walletBalance)
    .where(
      and(eq(walletBalance.walletId, walletId), eq(walletBalance.currency, balanceKey(currency))),
    )
    .for('update');
  return row?.amount ?? MONEY_ZERO;
}

export async function readWalletBalances(
  txn: DrizzleDb,
  userId: User['id'],
  defaultCurrency = DEFAULT_WALLET_CURRENCY,
): Promise<{ activeCurrency: string; balances: { currency: string; balance: string }[] }> {
  const [record] = await txn.select().from(wallet).where(eq(wallet.userId, userId));

  if (!record) {
    return { activeCurrency: defaultCurrency, balances: [] };
  }

  const balances = await txn
    .select({ currency: walletBalance.currency, balance: walletBalance.amount })
    .from(walletBalance)
    .where(eq(walletBalance.walletId, record.id))
    .orderBy(walletBalance.currency);

  return { activeCurrency: record.currency, balances };
}

export async function resolveWalletBalance(
  txn: DrizzleDb,
  userId: User['id'],
  defaultCurrency = DEFAULT_WALLET_CURRENCY,
): Promise<{ balance: string; currency: string }> {
  const [record] = await txn.select().from(wallet).where(eq(wallet.userId, userId));
  if (!record) {
    return { balance: MONEY_ZERO, currency: defaultCurrency };
  }
  return {
    balance: await readWalletBalance(txn, record.id, record.currency),
    currency: record.currency,
  };
}
