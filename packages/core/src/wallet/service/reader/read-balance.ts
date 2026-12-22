import { eq } from 'drizzle-orm';
import type { WalletBalancesReading, User, TurnoverSummary } from '@openora/core/contracts';
import { wallet } from '../../schema/index.js';
import { readWalletBalances, resolveWalletBalance } from '../shared/read-wallet-balance.js';
import { turnoverSummary } from '../turnover/turnover-summary.js';
import { type WalletReaderDeps, readerDb } from './deps.js';

export function readBalances(
  deps: WalletReaderDeps,
  userId: User['id'],
  tx?: unknown,
): Promise<WalletBalancesReading> {
  return readWalletBalances(readerDb(deps, tx), userId, deps.defaultCurrency);
}

export async function readTurnover(
  deps: WalletReaderDeps,
  userId: User['id'],
  tx?: unknown,
): Promise<TurnoverSummary> {
  if (!deps.turnover) {
    throw new Error('WalletReaderService.readTurnover: no TurnoverService bound');
  }
  return turnoverSummary(deps.turnover(), userId, tx);
}

export async function hasWallet(
  deps: WalletReaderDeps,
  userId: User['id'],
  tx: unknown,
): Promise<boolean> {
  const [row] = await readerDb(deps, tx)
    .select({ id: wallet.id })
    .from(wallet)
    .where(eq(wallet.userId, userId));
  return row !== undefined;
}

export function readBalance(
  deps: WalletReaderDeps,
  userId: User['id'],
): Promise<{ balance: string; currency: string }> {
  return resolveWalletBalance(deps.drizzle.db, userId, deps.defaultCurrency);
}
