import { and, eq, or, gt } from 'drizzle-orm';
import { type User, periodWindow, RgRateUnavailableError } from '@openora/core/contracts';
import { foldAsync, moneyToNumber } from '@openora/core/server';
import { rgExclusion, userLimit, rgFlag } from '../../schema/index.js';
import { type LimitReading, limitTypeVerdict, thresholdPct } from './limit-type-verdict.js';
import { requireLimitCurrency } from '../rg-limit/require-limit-currency.js';
import { RgLimitCurrencyUnresolvedError } from '../rg-limit/rg-limit.errors.js';
import { clearRgFlag } from './clear-rg-flag.js';
import { type RgMonitorDeps, rgMonitoringLogger } from './deps.js';
import { raiseRgFlag } from './raise-rg-flag.js';
import type { RgEvalTrigger } from './rg-eval-triggers.js';
import { isMoneyLimit, type MoneyLimit, spendForLimit } from './spend-for-limit.js';

export async function evaluateUser(
  deps: RgMonitorDeps,
  userId: User['id'],
  trigger: RgEvalTrigger,
) {
  const now = new Date();
  if (trigger === 'rg.exclusion.login_blocked') {
    const active = await deps.drizzle.db
      .select({ kind: rgExclusion.kind })
      .from(rgExclusion)
      .where(
        and(
          eq(rgExclusion.userId, userId),
          eq(rgExclusion.status, 'active'),
          or(eq(rgExclusion.kind, 'self_exclusion'), gt(rgExclusion.expiresAt, now)),
        ),
      );
    const kind = active.some((e) => e.kind === 'self_exclusion')
      ? 'self_exclusion'
      : (active[0]?.kind ?? null);
    await raiseRgFlag(deps, {
      userId,
      flagType: 'self_excluded_login',
      limitType: null,
      detail: { trigger, kind },
    });
    return;
  }
  const [limits, flagged] = await Promise.all([
    deps.drizzle.db
      .select()
      .from(userLimit)
      .where(eq(userLimit.userId, userId))
      .orderBy(userLimit.type, userLimit.period, userLimit.currency),
    deps.drizzle.db
      .select({ limitType: rgFlag.limitType })
      .from(rgFlag)
      .where(
        and(
          eq(rgFlag.userId, userId),
          eq(rgFlag.flagType, 'limit_threshold'),
          eq(rgFlag.status, 'active'),
        ),
      ),
  ]);

  const readings = await foldAsync(limits.filter(isMoneyLimit), {
    seed: [] as { limitType: string; reading: LimitReading }[],
    step: async (done, limit) => [
      ...done,
      { limitType: limit.type, reading: await readLimitUsage(deps, { userId, limit, now }) },
    ],
  });
  const limitTypes = new Set([
    ...flagged.flatMap(({ limitType }) => limitType ?? []),
    ...readings.map(({ limitType }) => limitType),
  ]);

  for (const limitType of limitTypes) {
    const verdict = limitTypeVerdict(
      readings.filter((entry) => entry.limitType === limitType).map(({ reading }) => reading),
    );
    if (verdict.kind === 'raise') {
      await raiseRgFlag(deps, {
        userId,
        flagType: 'limit_threshold',
        limitType,
        detail: verdict.detail,
      });
    } else if (verdict.kind === 'clear') {
      await clearRgFlag(deps, userId, 'limit_threshold', limitType);
    }
  }
}

async function readLimitUsage(
  deps: RgMonitorDeps,
  {
    userId,
    limit,
    now,
  }: {
    userId: User['id'];
    limit: MoneyLimit;
    now: Date;
  },
): Promise<LimitReading> {
  const { from } = periodWindow(limit.period, now);
  try {
    const currency = requireLimitCurrency(limit).currency;
    const actual = await spendForLimit(deps, {
      db: deps.drizzle.db,
      userId,
      type: limit.type,
      period: limit.period,
      from,
      limitCurrency: currency,
    });
    return {
      kind: 'read',
      detail: {
        actual,
        limit: limit.amount,
        period: limit.period,
        pct: thresholdPct(moneyToNumber(actual), moneyToNumber(limit.amount)),
        currency,
      },
    };
  } catch (err) {
    if (
      !(err instanceof RgRateUnavailableError) &&
      !(err instanceof RgLimitCurrencyUnresolvedError)
    ) {
      throw err;
    }
    rgMonitoringLogger.warn(
      { err, userId, limitType: limit.type },
      'RG flag evaluation skipped: rate or currency missing',
    );
    return { kind: 'unknown' };
  }
}
