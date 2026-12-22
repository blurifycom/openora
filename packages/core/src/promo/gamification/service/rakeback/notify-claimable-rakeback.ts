import { eq, and, or, isNull, lt, gt, sql, asc } from 'drizzle-orm';
import { DAY_MS, type DomainEventPayload, type Uuid } from '@openora/core/contracts';
import { moneyCompare, foldAsync } from '@openora/core/server';
import type { RakebackCurrencyAmount } from '../../contract/index.js';
import { promoRakebackAccrual, promoPlayerRank } from '../../schema/index.js';
import { claimBlockerOf } from '../shared/claim-blocker-of.js';
import { priceRakeback } from './price-rakeback.js';
import type { Db, RakebackClaimDeps } from './rakeback.types.js';
import { findRakebackBlocker } from './find-rakeback-blocker.js';

const NOTIFY_INTERVAL_MS = DAY_MS;

async function findReminderCandidates(deps: RakebackClaimDeps, now: Date, cutoff: Date) {
  const db = deps.drizzle.db;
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
  return candidates;
}

async function readAccruedByUser(db: Db, candidates: Uuid[]) {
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
    byUser.set(userId, [...(byUser.get(userId) ?? []), { currency, amount }]);
  }
  return byUser;
}

async function claimReminder(
  deps: RakebackClaimDeps,
  { userId, amounts }: { userId: Uuid; amounts: RakebackCurrencyAmount[] },
  now: Date,
  cutoff: Date,
) {
  const db = deps.drizzle.db;
  const totals = await priceRakeback(db, deps.rates, deps.referenceCurrency, amounts);
  if (moneyCompare(totals.referenceTotal, deps.claimMinimum) < 0) {
    await db
      .update(promoPlayerRank)
      .set({ rakebackReminderCheckedAt: now })
      .where(eq(promoPlayerRank.userId, userId));
    return null;
  }
  if ((await findRakebackBlocker(deps, userId, totals)) !== null) {
    return null;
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
  return claimed ? totals : null;
}

export async function notifyClaimableRakeback(
  deps: RakebackClaimDeps,
  announce: (claimable: DomainEventPayload<'promo.rakeback.claimable'>) => void,
  now = new Date(),
): Promise<number> {
  const db = deps.drizzle.db;
  const cutoff = new Date(now.getTime() - NOTIFY_INTERVAL_MS);
  const candidates = await findReminderCandidates(deps, now, cutoff);
  if (candidates.length === 0) {
    return 0;
  }
  const byUser = await readAccruedByUser(db, candidates);
  return foldAsync(byUser, {
    seed: 0,
    step: async (notified, [userId, amounts]) => {
      const totals = await claimReminder(deps, { userId, amounts }, now, cutoff);
      if (!totals) {
        return notified;
      }
      announce({ userId, amount: totals.referenceTotal, currency: totals.referenceCurrency });
      return notified + 1;
    },
  });
}
