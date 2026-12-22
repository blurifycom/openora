import { eq } from 'drizzle-orm';
import type { TurnoverSummary, User } from '@openora/core/contracts';
import { moneySubtract } from '@openora/core/server';
import { walletTurnover } from '../../schema/index.js';
import { type WalletTurnoverDeps, turnoverOn, turnoverDb } from './deps.js';
import { maxZero, isMet, readTurnoverRow } from './lock-turnover-row.js';
import type { TurnoverRow } from './turnover.types.js';

export function emptySummary(deps: WalletTurnoverDeps, enabled: boolean): TurnoverSummary {
  return {
    enabled,
    pivotCurrency: deps.deps.pivotCurrency,
    required: '0',
    progress: '0',
    remaining: '0',
    dustThreshold: deps.deps.config.dustThreshold,
    locked: false,
    pendingCount: 0,
    updatedAt: null,
  };
}

export function toSummary(deps: WalletTurnoverDeps, row: TurnoverRow): TurnoverSummary {
  const remaining = maxZero(moneySubtract(row.required, row.progress));
  return {
    enabled: true,
    pivotCurrency: row.pivotCurrency,
    required: row.required,
    progress: row.progress,
    remaining,
    dustThreshold: deps.deps.config.dustThreshold,
    locked: !isMet(deps, row),
    pendingCount: row.pendingCount,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function turnoverSummary(
  deps: WalletTurnoverDeps,
  userId: User['id'],
  tx?: unknown,
): Promise<TurnoverSummary> {
  if (!turnoverOn(deps)) {
    return emptySummary(deps, false);
  }
  const [row] = await turnoverDb(deps, tx)
    .select()
    .from(walletTurnover)
    .where(eq(walletTurnover.userId, userId));
  return row ? toSummary(deps, row) : emptySummary(deps, true);
}

export async function turnoverSummaryForAdmin(
  deps: WalletTurnoverDeps,
  userId: User['id'],
): Promise<TurnoverSummary> {
  const row = await readTurnoverRow(deps.deps.drizzle.db, userId);
  if (!row) {
    return emptySummary(deps, turnoverOn(deps));
  }
  const summary = toSummary(deps, row);
  return turnoverOn(deps) ? summary : { ...summary, enabled: false, locked: false };
}
