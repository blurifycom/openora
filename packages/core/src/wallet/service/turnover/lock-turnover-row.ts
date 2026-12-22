import { eq, sql } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { moneyCompare, moneySubtract, type DrizzleDb, moneyAdd } from '@openora/core/server';
import { walletTurnover } from '../../schema/index.js';
import type { WalletTurnoverDeps } from './deps.js';
import type { TurnoverRow } from './turnover.types.js';

export const maxZero = (amount: string): string => (moneyCompare(amount, '0') > 0 ? amount : '0');

export const minMoney = (a: string, b: string): string => (moneyCompare(a, b) <= 0 ? a : b);

export function isMet(deps: WalletTurnoverDeps, row: TurnoverRow): boolean {
  const remaining = maxZero(moneySubtract(row.required, row.progress));
  return moneyCompare(remaining, deps.deps.config.dustThreshold) <= 0 && row.pendingCount === 0;
}

export async function lockTurnoverRow(
  db: DrizzleDb,
  userId: User['id'],
): Promise<TurnoverRow | undefined> {
  const [row] = await db
    .select()
    .from(walletTurnover)
    .where(eq(walletTurnover.userId, userId))
    .for('update');
  return row;
}

export async function lockSinceClear(
  db: DrizzleDb,
  userId: User['id'],
): Promise<{ row: TurnoverRow; clearedSinceStart: boolean } | undefined> {
  const [locked] = await db
    .select({
      row: walletTurnover,
      clearedSinceStart: sql<boolean>`coalesce(${walletTurnover.clearedAt} >= now(), false)`,
    })
    .from(walletTurnover)
    .where(eq(walletTurnover.userId, userId))
    .for('update');
  return locked;
}

export async function readTurnoverRow(
  db: DrizzleDb,
  userId: User['id'],
): Promise<TurnoverRow | undefined> {
  const [row] = await db.select().from(walletTurnover).where(eq(walletTurnover.userId, userId));
  return row;
}

export async function writeTurnoverRow(
  deps: WalletTurnoverDeps,
  db: DrizzleDb,
  row: TurnoverRow,
  values: Partial<Pick<TurnoverRow, 'required' | 'progress' | 'pendingCount'>>,
): Promise<void> {
  const [updated] = await db
    .update(walletTurnover)
    .set(values)
    .where(eq(walletTurnover.userId, row.userId))
    .returning();
  if (updated && !isMet(deps, row) && isMet(deps, updated)) {
    await deps.deps.events.emitInTransaction(db, 'wallet.turnover.met', {
      userId: updated.userId,
      pivotCurrency: updated.pivotCurrency,
      required: updated.required,
      progress: updated.progress,
    });
  }
}

export function countable(row: TurnoverRow, contribution: string): string {
  return row.pendingCount > 0
    ? contribution
    : minMoney(contribution, maxZero(moneySubtract(row.required, row.progress)));
}

export async function moveProgress(
  deps: WalletTurnoverDeps,
  db: DrizzleDb,
  userId: User['id'],
  delta: string,
): Promise<void> {
  const row = await lockTurnoverRow(db, userId);
  if (!row) {
    return;
  }
  await writeTurnoverRow(deps, db, row, { progress: maxZero(moneyAdd(row.progress, delta)) });
}
