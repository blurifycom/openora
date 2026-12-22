import { eq } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import {
  type DrizzleDb,
  isPositiveMoney,
  moneyMultiplyDivide,
  moneyAdd,
} from '@openora/core/server';
import { walletTurnover, walletTurnoverConfig } from '../../schema/index.js';
import { type WalletTurnoverDeps, turnoverOn } from '../turnover/deps.js';
import { CONFIG_KEY } from '../turnover/get-turnover-config.js';
import {
  readTurnoverRow,
  isMet,
  lockSinceClear,
  countable,
  writeTurnoverRow,
} from '../turnover/lock-turnover-row.js';
import { price } from '../turnover/price-pending-now.js';
import type { TurnoverStake, TurnoverStakeStamp, TurnoverRow } from '../turnover/turnover.types.js';

export async function tracks(tx: unknown, userId: User['id']): Promise<boolean> {
  return (await readTurnoverRow(tx as DrizzleDb, userId)) !== undefined;
}

export async function stakeStamp(
  deps: WalletTurnoverDeps,
  tx: unknown,
  { userId, product, currency, realPart }: TurnoverStake,
): Promise<(TurnoverStakeStamp & { row: TurnoverRow }) | null> {
  if (!turnoverOn(deps) || product === undefined || !isPositiveMoney(realPart)) {
    return null;
  }
  const db = tx as DrizzleDb;
  const [owed] = await db
    .select({ row: walletTurnover, overrides: walletTurnoverConfig.productPercent })
    .from(walletTurnover)
    .leftJoin(walletTurnoverConfig, eq(walletTurnoverConfig.singletonKey, CONFIG_KEY))
    .where(eq(walletTurnover.userId, userId));
  if (!owed || isMet(deps, owed.row)) {
    return null;
  }
  const percent = owed.overrides?.[product] ?? deps.deps.config.productPercent[product];
  if (percent === 0) {
    return null;
  }
  const pivotValue = await price(deps, {
    amount: realPart,
    currency,
    pivotCurrency: owed.row.pivotCurrency,
    tx: db,
  });
  if (pivotValue === null) {
    return null;
  }
  const contribution = moneyMultiplyDivide(pivotValue, String(percent), '100');
  if (!isPositiveMoney(contribution)) {
    return null;
  }
  const locked = await lockSinceClear(db, userId);
  if (!locked || locked.clearedSinceStart || isMet(deps, locked.row)) {
    return null;
  }
  if (deps.deps.config.countAtSettle.includes(product)) {
    return { contribution, state: 'deferred', row: locked.row };
  }
  return {
    contribution: countable(locked.row, contribution),
    state: 'counted',
    row: locked.row,
  };
}

export async function countStake(
  deps: WalletTurnoverDeps,
  tx: unknown,
  { row, contribution }: { row: TurnoverRow; contribution: string },
): Promise<void> {
  await writeTurnoverRow(deps, tx as DrizzleDb, row, {
    progress: moneyAdd(row.progress, contribution),
  });
}
