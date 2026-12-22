import { LIVE_STATUSES } from '../shared/is-live-grant-in.js';
import { and, inArray, sql, eq, isNull } from 'drizzle-orm';
import { moneySubtract, moneyCompare, MONEY_ZERO, type DrizzleTx } from '@openora/core/server';
import type { TransferGrantSource } from '../../contract/index.js';
import { promoGrant, promoGrantRound, type PromoGrant } from '../../schema/index.js';
import { capConversion } from '../shared/complete-grant.js';
import type { GrantConversionDeps } from '../shared/deps.js';

export const isLiveTransferGrant = (sources: readonly TransferGrantSource[]) =>
  and(
    inArray(promoGrant.status, [...LIVE_STATUSES]),
    sql`${promoGrant.expiresAt} > now()`,
    inArray(promoGrant.source, [...sources]),
  );

export const openRound = sql`exists (select 1 from ${promoGrantRound} where ${promoGrantRound.grantId} = ${promoGrant.id} and ${promoGrantRound.settledAt} is null)`;

export const remainingWagering = (
  grant: Pick<PromoGrant, 'wageringRequired' | 'wageringProgress'>,
) => {
  const left = moneySubtract(grant.wageringRequired, grant.wageringProgress);
  return moneyCompare(left, MONEY_ZERO) > 0 ? left : MONEY_ZERO;
};

export async function previewConversion(
  deps: GrantConversionDeps,
  grantId: PromoGrant['id'],
  sources: readonly TransferGrantSource[],
) {
  const db = deps.drizzle.db;
  const [grant] = await db
    .select()
    .from(promoGrant)
    .where(and(eq(promoGrant.id, grantId), isLiveTransferGrant(sources)));
  if (!grant) {
    return null;
  }
  if (await grantHasOpenRound(db, grantId)) {
    return 'open_round';
  }
  const cash = capConversion(grant.bonusBalance, grant.grantedAmount, grant.terms.maxWinMultiplier);
  return {
    grantId,
    userId: grant.userId,
    currency: grant.currency,
    cash,
    requiredInCurrency: moneyCompare(cash, MONEY_ZERO) > 0 ? remainingWagering(grant) : MONEY_ZERO,
    entryStatus: null,
  };
}

export async function grantHasOpenRound(db: Pick<DrizzleTx, 'select'>, grantId: PromoGrant['id']) {
  const [open] = await db
    .select({ id: promoGrantRound.id })
    .from(promoGrantRound)
    .where(and(eq(promoGrantRound.grantId, grantId), isNull(promoGrantRound.settledAt)))
    .limit(1);
  return open !== undefined;
}
