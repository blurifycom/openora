import { sql, eq, and, asc, or } from 'drizzle-orm';
import { createCell, type Uuid } from '@openora/core/contracts';
import {
  type DrizzleTx,
  moneyCompare,
  moneySubtract,
  moneyScaleBy,
  moneyDivide,
  mapConcurrent,
} from '@openora/core/server';
import {
  promoOffer,
  promoOptInDeposit,
  promoOptIn,
  type PromoOfferRow,
  promoGrant,
  type PromoGrant,
  promoGrantDeposit,
  type PromoOptIn as PromoOptInRow,
} from '../../schema/index.js';
import { DEFAULT_FUND_SETTINGS, depositBuckets, wageringBase } from '../shared/fund-bucket.js';
import {
  hasRepresentableMaxBet,
  isFirstDepositByLifetimeTotal,
  createQuoter,
  findFirstQualifying,
  denominateOffer,
  positiveOrZero,
} from './create-quoter.js';
import { offerIneligibility } from './offer-ineligibility.js';
import type { OfferDeps } from '../shared/deps.js';
import { toOffer } from './offer.mappers.js';
import {
  type Deposit,
  type OfferContext,
  type GrantedBonus,
  isUnpriced,
  type GrantRefusal,
  type DenominatedOffer,
  type Quote,
} from './offer.types.js';

const isDepositTriggered = sql`${promoOffer.rules} ->> 'periodDays' is null`;

type DepositRun = {
  deposit: Deposit;
  context: OfferContext;
  isFirstDeposit: boolean;
  at: Date;
  quote: Quote;
  currentRealBalance: () => Promise<string>;
};

type PricedClaim = { offer: PromoOfferRow; priced: DenominatedOffer };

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
  const run: DepositRun = {
    deposit,
    context,
    isFirstDeposit,
    at: new Date(),
    quote: createQuoter(deps, tx),
    currentRealBalance: realBalanceReader(deps, tx, deposit),
  };
  const claims = await lockDepositClaims(tx, deposit);
  const claimed = await mapConcurrent(claims, 1, async ({ optIn, offer }) => {
    if (!offer.allCurrencies && offer.currency !== deposit.currency) {
      return null;
    }
    if (!(await countOptInDeposit(tx, deposit, optIn.id)) || isRestricted) {
      return null;
    }
    const priced = await priceClaim(deps, tx, run, offer);
    if (priced === null) {
      return null;
    }
    const bonus = await openOfferGrant(deps, tx, run, { offer, priced });
    if (bonus !== null) {
      await markOptInClaimed(tx, optIn.id, { deposit, priced, grantId: bonus.grantId });
    }
    return bonus;
  });
  const granted = claimed.flatMap((bonus) => (bonus === null ? [] : [bonus]));

  const earned = granted.find((bonus) => bonus.currency === deposit.currency);
  if (earned) {
    await countGrantDeposit(tx, deposit, earned.grantId);
  } else if (!isRestricted) {
    await addDepositToUnlinked(tx, deposit);
  }
  return granted;
}

function realBalanceReader(deps: OfferDeps, tx: DrizzleTx, { userId, currency }: Deposit) {
  const cached = createCell<string | null>(null);
  return async () => {
    const known = cached.get();
    if (known !== null) {
      return known;
    }
    const { balances } = await deps.wallet.getBalances(userId, tx);
    const balance = balances.find((row) => row.currency === currency)?.balance ?? '0';
    cached.set(balance);
    return balance;
  };
}

async function countOptInDeposit(
  tx: DrizzleTx,
  deposit: Deposit,
  optInId: PromoOptInRow['id'],
): Promise<boolean> {
  const inserted = await tx
    .insert(promoOptInDeposit)
    .values({ optInId, transactionId: deposit.transactionId, amount: deposit.amount })
    .onConflictDoNothing()
    .returning({ id: promoOptInDeposit.id });
  return inserted.length > 0;
}

async function priceClaim(
  deps: OfferDeps,
  tx: DrizzleTx,
  { deposit, context, isFirstDeposit, at, quote }: DepositRun,
  offer: PromoOfferRow,
): Promise<DenominatedOffer | null> {
  const first = await findFirstQualifying(deps, deposit.userId, offer, {
    context,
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
    ...(priced === null ? {} : { deposit: { amount: deposit.amount, currency: deposit.currency } }),
    ...context,
  });
  if (refusal !== null) {
    return null;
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
    return null;
  }
  if (!hasRepresentableMaxBet(priced.terms)) {
    await refuseOfferGrant(deps, tx, {
      deposit,
      offer,
      grantRefusal: { reason: 'unrepresentable_terms' },
    });
    return null;
  }
  return priced;
}

async function openOfferGrant(
  deps: OfferDeps,
  tx: DrizzleTx,
  { deposit, currentRealBalance }: DepositRun,
  { offer, priced }: PricedClaim,
): Promise<GrantedBonus | null> {
  const funds = priced.terms.funds ?? DEFAULT_FUND_SETTINGS;
  const buckets = depositBuckets({
    deposit: deposit.amount,
    matchPercent: offer.matchPercent,
    maxGrantAmount: priced.maxGrantAmount,
    decimals: funds.decimals,
  });
  const amount = buckets.bonus;
  if (moneyCompare(amount, '0') <= 0) {
    return null;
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
  if (!created.ok) {
    if (created.reason !== 'slot_taken') {
      deps.logger.error(
        { userId: deposit.userId, offerId: offer.id, reason: created.reason },
        'promo offer grant refused',
      );
    }
    return null;
  }
  return {
    userId: deposit.userId,
    grantId: created.grantId,
    currency: priced.currency,
    grantedAmount: amount,
    wageringRequired,
    offerId: offer.id,
  };
}

async function markOptInClaimed(
  tx: DrizzleTx,
  optInId: PromoOptInRow['id'],
  { deposit, priced, grantId }: { deposit: Deposit; priced: DenominatedOffer; grantId: Uuid },
) {
  await tx
    .update(promoOptIn)
    .set({
      accumulatedDeposit: priced.convertedFrom
        ? moneyDivide(deposit.amount, priced.convertedFrom.rate)
        : deposit.amount,
      grantId,
    })
    .where(eq(promoOptIn.id, optInId));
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
