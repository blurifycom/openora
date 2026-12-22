import type { User, LimitType, LimitPeriod } from '@openora/core/contracts';
import type { DrizzleDb, DrizzleTx } from '@openora/core/server';
import type { UserLimit } from '../../schema/index.js';
import type { RgMonitorDeps } from './deps.js';

export type MoneyLimit = UserLimit & { amount: string };

export function isMoneyLimit(limit: UserLimit): limit is MoneyLimit {
  return limit.period !== 'session' && limit.type !== 'session' && limit.amount !== null;
}

export function spendForLimit(
  deps: RgMonitorDeps,
  {
    db,
    userId,
    type,
    period,
    from,
    limitCurrency,
  }: {
    db: DrizzleDb | DrizzleTx;
    userId: User['id'];
    type: LimitType;
    period: LimitPeriod;
    from: Date;
    limitCurrency: string;
  },
): Promise<string> {
  return deps.ledger.spendFor(db, userId, type, period, from, limitCurrency);
}
