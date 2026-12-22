import { eq, and, or, isNull, lt, gt, sql, asc } from 'drizzle-orm';
import { DAY_MS, type DomainEventPayload, type Uuid } from '@openora/core/contracts';
import { moneyCompare } from '@openora/core/server';
import type { RakebackCurrencyAmount } from '../../contract/index.js';
import { promoRakebackAccrual, promoPlayerRank } from '../../schema/index.js';
import { claimBlockerOf } from '../shared/claim-blocker-of.js';
import { priceRakeback } from './price-rakeback.js';
import type { RakebackClaimDeps } from '../shared/deps.js';
import { findRakebackBlocker } from './find-rakeback-blocker.js';

const NOTIFY_INTERVAL_MS = DAY_MS;

export async function notifyClaimableRakeback(
  deps: RakebackClaimDeps,
  announce: (claimable: DomainEventPayload<'promo.rakeback.claimable'>) => void,
  now = new Date(),
): Promise<number> {
  const db = deps.drizzle.db;
  const cutoff = new Date(now.getTime() - NOTIFY_INTERVAL_MS);
  const accrued = await db
    .selectDistinct({ userId: promoRakebackAccrual.userId })
    .from(promoRakebackAccrual)
    .innerJoin(promoPlayerRank, eq(promoPlayerRank.userId, promoRakebackAccrual.userId))
    .where(
      and(
        eq(promoRakebackAccrual.status, 'accrued'),
        or(
          isNull(promoPlayerRank.lastClaimableNotifiedAt),
          lt(promoPlayerRank.lastClaimableNotifiedAt, cutoff),
        ),
        or(
          isNull(promoPlayerRank.rakebackReminderCheckedAt),
          gt(promoRakebackAccrual.createdAt, promoPlayerRank.rakebackReminderCheckedAt),
        ),
      ),
    );
  const states = (await deps.eligibility?.statesOf(accrued.map((row) => row.userId))) ?? new Map();
  const candidates = accrued
    .map((row) => row.userId)
    .filter((userId) => claimBlockerOf(states.get(userId) ?? null, now) === null);
  if (candidates.length === 0) {
    return 0;
  }
  const rows = await db
    .select({
      userId: promoRakebackAccrual.userId,
      currency: promoRakebackAccrual.currency,
      amount: sql<string>`sum(${promoRakebackAccrual.amount})::text`,
    })
    .from(promoRakebackAccrual)
    .where(
      and(
        eq(promoRakebackAccrual.status, 'accrued'),
        sql`${promoRakebackAccrual.userId} = ANY(${sql.param(candidates)}::uuid[])`,
      ),
    )
    .groupBy(promoRakebackAccrual.userId, promoRakebackAccrual.currency)
    .orderBy(asc(promoRakebackAccrual.userId), asc(promoRakebackAccrual.currency));
  const byUser = new Map<Uuid, RakebackCurrencyAmount[]>();
  for (const { userId, currency, amount } of rows) {
    const amounts = byUser.get(userId) ?? [];
    amounts.push({ currency, amount });
    byUser.set(userId, amounts);
  }
  let notified = 0;
  for (const [userId, amounts] of byUser) {
    const totals = await priceRakeback(db, deps.rates, deps.referenceCurrency, amounts);
    if (moneyCompare(totals.referenceTotal, deps.claimMinimum) < 0) {
      await db
        .update(promoPlayerRank)
        .set({ rakebackReminderCheckedAt: now })
        .where(eq(promoPlayerRank.userId, userId));
      continue;
    }
    if ((await findRakebackBlocker(deps, userId, totals)) !== null) {
      continue;
    }
    const [claimed] = await db
      .update(promoPlayerRank)
      .set({ lastClaimableNotifiedAt: now })
      .where(
        and(
          eq(promoPlayerRank.userId, userId),
          or(
            isNull(promoPlayerRank.lastClaimableNotifiedAt),
            lt(promoPlayerRank.lastClaimableNotifiedAt, cutoff),
          ),
        ),
      )
      .returning({ userId: promoPlayerRank.userId });
    if (!claimed) {
      continue;
    }
    announce({ userId, amount: totals.referenceTotal, currency: totals.referenceCurrency });
    notified += 1;
  }
  return notified;
}
