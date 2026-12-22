import { sql, and, eq, or, gt, isNull, notExists } from 'drizzle-orm';
import { type User, RgLimitExceededError } from '@openora/core/contracts';
import {
  type DrizzleDb,
  type DrizzleTx,
  moneyAdd,
  isPositiveMoney,
  moneyCompare,
  mapConcurrent,
  MONEY_ZERO,
} from '@openora/core/server';
import { walletOnRampOrder, walletTransaction, wallet } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';
import { WalletReferenceRateUnavailableError } from '../shared/shared.errors.js';

const UNOPENED_ON_RAMP_HOLD = '15 minutes';

const UNCREDITED_ON_RAMP_HOLD = '1 day';

export async function assertWithinRgDepositLimit(
  deps: Pick<WalletDeps, 'rgLimits' | 'rates'>,
  tx: DrizzleDb | DrizzleTx,
  { userId, amount, currency }: { userId: User['id']; amount: string; currency: string },
) {
  if (!deps.rgLimits) {
    return;
  }
  const pending = await uncreditedOnRampTotal(deps, tx, userId, currency);
  const decision = await deps.rgLimits.checkDeposit(
    tx,
    userId,
    moneyAdd(amount, pending),
    currency,
  );
  if (decision.allowed) {
    return;
  }
  const countsPending =
    isPositiveMoney(pending) &&
    decision.currency === currency &&
    moneyCompare(decision.used, decision.limit) !== 0;
  throw new RgLimitExceededError(
    'deposit_limit_exceeded',
    countsPending ? { ...decision, used: moneyAdd(decision.used, pending) } : decision,
  );
}

async function uncreditedOnRampTotal(
  deps: Pick<WalletDeps, 'rates'>,
  tx: DrizzleDb | DrizzleTx,
  userId: User['id'],
  currency: string,
): Promise<string> {
  const order = walletOnRampOrder;
  const openByFiat = await tx
    .select({
      fiatCurrency: order.fiatCurrency,
      total: sql<string>`sum(${order.fiatAmount})::text`,
    })
    .from(order)
    .where(
      and(
        eq(order.userId, userId),
        or(
          eq(order.status, 'processing'),
          and(
            eq(order.status, 'pending'),
            or(
              gt(order.expiresAt, sql`now()`),
              and(
                isNull(order.expiresAt),
                gt(order.createdAt, sql`now() - ${UNOPENED_ON_RAMP_HOLD}::interval`),
              ),
            ),
          ),
          and(
            eq(order.status, 'completed'),
            gt(order.updatedAt, sql`now() - ${UNCREDITED_ON_RAMP_HOLD}::interval`),
            notExists(
              tx
                .select({ id: walletTransaction.id })
                .from(walletTransaction)
                .innerJoin(wallet, eq(wallet.id, walletTransaction.walletId))
                .where(
                  and(
                    eq(walletTransaction.txHash, order.txHash),
                    eq(wallet.userId, order.userId),
                    eq(walletTransaction.type, 'deposit'),
                    eq(walletTransaction.status, 'completed'),
                  ),
                ),
            ),
          ),
        ),
      ),
    )
    .groupBy(order.fiatCurrency);
  const totals = await mapConcurrent(openByFiat, 1, async (open) => {
    if (open.fiatCurrency === currency) {
      return open.total;
    }
    const converted =
      (await deps.rates?.convert(open.total, open.fiatCurrency, currency, tx)) ?? null;
    if (converted === null) {
      throw new WalletReferenceRateUnavailableError(open.fiatCurrency, currency);
    }
    return converted;
  });
  return totals.reduce<string>((sum, total) => moneyAdd(sum, total), MONEY_ZERO);
}
