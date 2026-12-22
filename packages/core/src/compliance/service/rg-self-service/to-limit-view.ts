import {
  MONEY_SCALE,
  type User,
  periodWindow,
  RgRateUnavailableError,
} from '@openora/core/contracts';
import {
  foldAsync,
  serializeRow,
  moneyCompare,
  moneySubtract,
  moneyCeilToScale,
  moneyFloorToScale,
  moneyToNumber,
} from '@openora/core/server';
import type { LimitView } from '../../contract/index.js';
import { pendingChangeStatus } from '../rg-limit-change/pending-change-status.js';
import { thresholdPct } from '../rg-monitoring/limit-type-verdict.js';
import { requireLimitCurrency } from '../rg-limit/require-limit-currency.js';
import { RgLimitCurrencyUnresolvedError } from '../rg-limit/rg-limit.errors.js';
import type { UserLimit } from '../../schema/index.js';
import { toWireCurrency } from '../rg-limit/to-limit-dto.js';
import { spendForLimit } from '../rg-monitoring/spend-for-limit.js';
import { type RgSelfDeps, rgSelfServiceLogger } from './deps.js';

const RG_LIMIT_MONEY_SCALE = MONEY_SCALE;

export function toLimitViews(
  deps: RgSelfDeps,
  userId: User['id'],
  rows: UserLimit[],
): Promise<LimitView[]> {
  return foldAsync(rows, {
    seed: [] as LimitView[],
    step: async (views, row) => [...views, await toLimitView(deps, userId, row)],
  });
}

async function readUsage(
  deps: RgSelfDeps,
  userId: User['id'],
  row: UserLimit,
  now: Date,
): Promise<string | null> {
  if (row.amount === null || row.period === 'session') {
    return null;
  }
  try {
    return await spendForLimit(deps.monitoring, {
      db: deps.drizzle.db,
      userId,
      type: row.type,
      period: row.period,
      from: periodWindow(row.period, now).from,
      limitCurrency: requireLimitCurrency(row).currency,
    });
  } catch (err) {
    if (
      !(err instanceof RgRateUnavailableError) &&
      !(err instanceof RgLimitCurrencyUnresolvedError)
    ) {
      throw err;
    }
    rgSelfServiceLogger.warn(
      { err, userId, limitId: row.id },
      'RG limit usage unavailable: rate or currency missing',
    );
    return null;
  }
}

function usageView(used: string | null, limit: string | null) {
  if (used === null || limit === null) {
    return { used: null, remaining: null, pct: null };
  }
  const remaining = moneyCompare(used, limit) >= 0 ? '0' : moneySubtract(limit, used);
  return {
    used: moneyCeilToScale(used, RG_LIMIT_MONEY_SCALE),
    remaining: moneyFloorToScale(remaining, RG_LIMIT_MONEY_SCALE),
    pct: thresholdPct(moneyToNumber(used), moneyToNumber(limit)),
  };
}

const NO_PENDING_VIEW = {
  pendingKind: null,
  pendingAmount: null,
  pendingMinutes: null,
  pendingCurrency: null,
  pendingStatus: null,
  pendingEffectiveAt: null,
  pendingExpiresAt: null,
} as const;

export async function toLimitView(
  deps: RgSelfDeps,
  userId: User['id'],
  row: UserLimit,
): Promise<LimitView> {
  const now = new Date();
  const status = pendingChangeStatus(row, now);
  const base = serializeRow(row, {
    dateFields: ['createdAt', 'pendingEffectiveAt', 'pendingExpiresAt'],
  });
  return {
    id: base.id,
    userId: base.userId,
    type: base.type,
    amount: base.amount,
    minutes: base.minutes,
    currency: toWireCurrency(row.type, row.currency),
    period: base.period,
    createdAt: base.createdAt,
    ...usageView(await readUsage(deps, userId, row, now), row.amount),
    ...(status === 'waiting' || status === 'ready'
      ? {
          pendingKind: row.pendingKind,
          pendingAmount: base.pendingAmount,
          pendingMinutes: row.pendingMinutes,
          pendingCurrency: toWireCurrency(row.type, row.pendingCurrency),
          pendingStatus: status,
          pendingEffectiveAt: base.pendingEffectiveAt,
          pendingExpiresAt: base.pendingExpiresAt,
        }
      : NO_PENDING_VIEW),
  };
}
