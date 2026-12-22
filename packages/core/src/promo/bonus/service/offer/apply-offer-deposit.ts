import { sql, eq, and, asc, or } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import {
  type DrizzleTx,
  moneyCompare,
  moneySubtract,
  moneyScaleBy,
  moneyDivide,
} from '@openora/core/server';
import {
  promoOffer,
  promoOptInDeposit,
  promoOptIn,
  type PromoOffer as PromoOfferRow,
  promoGrant,
  type PromoGrant,
  promoGrantDeposit,
  type PromoOptIn as PromoOptInRow,
} from '../../schema/index.js';
import { DEFAULT_FUND_SETTINGS, depositBuckets, wageringBase } from '../shared/fund-bucket.js';
import { hasRepresentableMaxBet } from './convert-offer-amounts.js';
import { offerIneligibility } from './offer-ineligibility.js';
import type { OfferDeps } from '../shared/deps.js';
import {
  isFirstDepositByLifetimeTotal,
  createQuoter,
  findFirstQualifying,
  denominateOffer,
  positiveOrZero,
} from './create-quoter.js';
import { toOffer } from './offer.mappers.js';
import {
  type Deposit,
  type OfferContext,
  type GrantedBonus,
  isUnpriced,
  type GrantRefusal,
} from './offer.types.js';

const isDepositTriggered = sql`${promoOffer.rules} ->> 'periodDays' is null`;

export async function applyOfferDeposit(
  deps: OfferDeps,
  tx: DrizzleTx,
  deposit: Deposit,
  context: OfferContext = {},
): Promise<GrantedBonus[]> {
  const isFirstDeposit = deps.wallet.isFirstDeposit
    ? await deps.wallet.isFirstDeposit(deposit.userId, deposit.transactionId, tx)
    : await isFirstDepositByLifetimeTotal(deps, deposit.userId, deposit.amount, tx);
  const isRestricted = await deps.playEligibility.isRestricted(deposit.userId, tx);
  const at = new Date();
  const quote = createQuoter(deps, tx);
  const granted: GrantedBonus[] = [];
  let realBalance: string | null = null;
  const currentRealBalance = async () => {
    realBalance ??=
      (await deps.wallet.getBalances(deposit.userId, tx)).balances.find(
        (row) => row.currency === deposit.currency,
      )?.balance ?? '0';
    return realBalance;
  };

  for (const { optIn, offer } of await lockDepositClaims(tx, deposit)) {
    if (!offer.allCurrencies && offer.currency !== deposit.currency) {
      continue;
    }
    const [counted] = await tx
      .insert(promoOptInDeposit)
      .values({ optInId: optIn.id, transactionId: deposit.transactionId, amount: deposit.amount })
      .onConflictDoNothing()
      .returning({ id: promoOptInDeposit.id });
    if (!counted) {
      continue;
    }

    if (isRestricted) {
      continue;
    }

    const first = await findFirstQualifying(deps, deposit.userId, offer, context, {
      tx,
      before: deposit.transactionId,
      quote,
    });
    const priced = await denominateOffer(offer, deposit.currency, quote);
    const refusal = offerIneligibility({
      offer:
        priced === null
          ? toOffer(offer)
          : { ...toOffer(offer), currency: priced.currency, minDeposit: priced.minDeposit },
      at,
      isFirstDeposit: first === undefined ? isFirstDeposit : first !== false,
      ...(priced === null
        ? {}
        : { deposit: { amount: deposit.amount, currency: deposit.currency } }),
      ...context,
    });
    if (refusal !== null) {
      continue;
    }
    if (priced === null || isUnpriced(first)) {
      await refuseOfferGrant(deps, tx, {
        deposit,
        offer,
        grantRefusal: {
          reason: 'no_exchange_rate',
          unpricedCurrency: isUnpriced(first) ? first.unpricedCurrency : deposit.currency,
        },
      });
      continue;
    }
    if (!hasRepresentableMaxBet(priced.terms)) {
      await refuseOfferGrant(deps, tx, {
        deposit,
        offer,
        grantRefusal: { reason: 'unrepresentable_terms' },
      });
      continue;
    }

    const funds = priced.terms.funds ?? DEFAULT_FUND_SETTINGS;
    const buckets = depositBuckets({
      deposit: deposit.amount,
      matchPercent: offer.matchPercent,
      maxGrantAmount: priced.maxGrantAmount,
      decimals: funds.decimals,
    });
    const amount = buckets.bonus;
    if (moneyCompare(amount, '0') <= 0) {
      continue;
    }

    const unlinked =
      funds.existingBalance === 'locked'
        ? positiveOrZero(moneySubtract(await currentRealBalance(), buckets.linked))
        : buckets.unlinked;
    const wageringRequired = moneyScaleBy(
      wageringBase(funds.rolloverBase, buckets),
      priced.terms.wageringMultiplier,
    );
    const created = await deps.grants.grant(tx, {
      userId: deposit.userId,
      currency: priced.currency,
      amount,
      buckets: { linked: buckets.linked, unlinked },
      wageringRequired,
      source: 'deposit',
      sourceRef: `${deposit.transactionId}:${offer.id}`,
      actor: { type: 'system' },
      offerId: offer.id,
      terms: priced.terms,
      ...(priced.convertedFrom === undefined ? {} : { convertedFrom: priced.convertedFrom }),
      onSlotTaken: 'refuse',
    });
    if (!created.ok && created.reason === 'slot_taken') {
      continue;
    }
    if (!created.ok) {
      deps.logger.error(
        { userId: deposit.userId, offerId: offer.id, reason: created.reason },
        'promo offer grant refused',
      );
      continue;
    }
    await tx
      .update(promoOptIn)
      .set({
        accumulatedDeposit: priced.convertedFrom
          ? moneyDivide(deposit.amount, priced.convertedFrom.rate)
          : deposit.amount,
        grantId: created.grantId,
      })
      .where(eq(promoOptIn.id, optIn.id));
    granted.push({
      userId: deposit.userId,
      grantId: created.grantId,
      currency: priced.currency,
      grantedAmount: amount,
      wageringRequired,
      offerId: offer.id,
    });
  }

  const earned = granted.find((bonus) => bonus.currency === deposit.currency);
  if (earned) {
    await countGrantDeposit(tx, deposit, earned.grantId);
  } else if (!isRestricted) {
    await addDepositToUnlinked(tx, deposit);
  }
  return granted;
}

async function refuseOfferGrant(
  deps: OfferDeps,
  tx: DrizzleTx,
  {
    deposit,
    offer,
    grantRefusal,
  }: { deposit: Deposit; offer: PromoOfferRow; grantRefusal: GrantRefusal },
) {
  const refusal = {
    userId: deposit.userId,
    offerKey: offer.key,
    depositTransactionId: deposit.transactionId,
    depositCurrency: deposit.currency,
    offerCurrency: offer.currency,
    ...grantRefusal,
  };
  deps.logger.warn({ ...refusal, offerId: offer.id }, 'promo offer grant refused');
  await deps.audit.recordInTransaction(tx, {
    actorType: 'system',
    action: 'promo.bonus.grant_refused',
    resourceType: 'promo_offer',
    resourceId: offer.id,
    after: refusal,
  });
}

async function addDepositToUnlinked(tx: DrizzleTx, deposit: Deposit) {
  const [grant] = await tx
    .select({ id: promoGrant.id })
    .from(promoGrant)
    .where(
      and(
        eq(promoGrant.userId, deposit.userId),
        eq(promoGrant.currency, deposit.currency),
        eq(promoGrant.status, 'active'),
        sql`${promoGrant.expiresAt} > now()`,
      ),
    )
    .orderBy(asc(promoGrant.expiresAt), asc(promoGrant.createdAt), asc(promoGrant.id))
    .limit(1)
    .for('update');
  if (!grant || !(await countGrantDeposit(tx, deposit, grant.id))) {
    return;
  }
  await tx
    .update(promoGrant)
    .set({ unlinkedCash: sql`${promoGrant.unlinkedCash} + ${deposit.amount}::numeric` })
    .where(eq(promoGrant.id, grant.id));
}

async function countGrantDeposit(
  tx: DrizzleTx,
  deposit: { amount: string; transactionId: Uuid },
  grantId: PromoGrant['id'],
): Promise<boolean> {
  const inserted = await tx
    .insert(promoGrantDeposit)
    .values({ transactionId: deposit.transactionId, grantId, amount: deposit.amount })
    .onConflictDoNothing()
    .returning({ transactionId: promoGrantDeposit.transactionId });
  return inserted.length > 0;
}

async function lockDepositClaims(
  tx: DrizzleTx,
  deposit: { userId: Uuid; currency: string },
): Promise<{ optIn: PromoOptInRow; offer: PromoOfferRow }[]> {
  const automatic = await tx
    .select({ id: promoOffer.id })
    .from(promoOffer)
    .where(
      and(
        eq(promoOffer.status, 'active'),
        eq(promoOffer.requiresOptIn, false),
        or(eq(promoOffer.allCurrencies, true), eq(promoOffer.currency, deposit.currency)),
        isDepositTriggered,
      ),
    );
  if (automatic.length > 0) {
    await tx
      .insert(promoOptIn)
      .values(automatic.map(({ id }) => ({ userId: deposit.userId, offerId: id })))
      .onConflictDoNothing();
  }

  return tx
    .select({ optIn: promoOptIn, offer: promoOffer })
    .from(promoOptIn)
    .innerJoin(promoOffer, eq(promoOffer.id, promoOptIn.offerId))
    .where(
      and(
        eq(promoOptIn.userId, deposit.userId),
        sql`${promoOptIn.grantId} is null`,
        isDepositTriggered,
      ),
    )
    .for('update', { of: promoOptIn });
}
