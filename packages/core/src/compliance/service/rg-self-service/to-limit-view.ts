import {
  MONEY_SCALE,
  type User,
  type LimitType,
  type LimitPeriod,
  periodWindow,
  RgRateUnavailableError,
} from '@openora/core/contracts';
import {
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

export async function toLimitViews(
  deps: RgSelfDeps,
  userId: User['id'],
  rows: UserLimit[],
): Promise<LimitView[]> {
  const views: LimitView[] = [];
  for (const row of rows) {
    views.push(await toLimitView(deps, userId, row));
  }
  return views;
}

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
  const isMoneyLimit = row.amount !== null && row.period !== 'session';
  let resolvedCurrency = row.currency;
  let used: string | null = null;
  if (isMoneyLimit) {
    try {
      const resolved = requireLimitCurrency(row);
      resolvedCurrency = resolved.currency;
      used = await spendForLimit(deps.monitoring, {
        db: deps.drizzle.db,
        userId,
        type: row.type as LimitType,
        period: row.period as LimitPeriod,
        from: periodWindow(row.period as LimitPeriod, now).from,
        limitCurrency: resolved.currency,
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
    }
  }
  const limit = row.amount;
  const remaining =
    used !== null && limit !== null
      ? moneyCompare(used, limit) >= 0
        ? '0'
        : moneySubtract(limit, used)
      : null;
  return {
    id: base.id,
    userId: base.userId,
    type: base.type,
    amount: base.amount,
    minutes: base.minutes,
    currency: toWireCurrency(row.type as LimitType, resolvedCurrency),
    period: base.period,
    createdAt: base.createdAt,
    used: used !== null ? moneyCeilToScale(used, RG_LIMIT_MONEY_SCALE) : null,
    remaining: remaining !== null ? moneyFloorToScale(remaining, RG_LIMIT_MONEY_SCALE) : null,
    pct:
      used !== null && limit !== null
        ? thresholdPct(moneyToNumber(used), moneyToNumber(limit))
        : null,
    ...(status === 'waiting' || status === 'ready'
      ? {
          pendingKind: row.pendingKind,
          pendingAmount: base.pendingAmount,
          pendingMinutes: row.pendingMinutes,
          pendingCurrency:
            row.pendingCurrency === null
              ? null
              : toWireCurrency(row.type as LimitType, row.pendingCurrency),
          pendingStatus: status,
          pendingEffectiveAt: base.pendingEffectiveAt,
          pendingExpiresAt: base.pendingExpiresAt,
        }
      : {
          pendingKind: null,
          pendingAmount: null,
          pendingMinutes: null,
          pendingCurrency: null,
          pendingStatus: null,
          pendingEffectiveAt: null,
          pendingExpiresAt: null,
        }),
  };
}
