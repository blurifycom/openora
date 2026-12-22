import type { BonusWagerArgs, BonusWagerOutcome } from '@openora/core/contracts';
import {
  type DrizzleTx,
  moneyCompare,
  MONEY_ZERO,
  moneyAdd,
  moneySubtract,
} from '@openora/core/server';
import { isRealMoneyOnlyProduct } from '../../contract/index.js';
import { type PromoGrant, promoGrantEntry } from '../../schema/index.js';
import { clampCounters } from '../shared/fund-bucket.js';
import { attributeStake } from './attribute-stake.js';
import { weightedStake } from './weighted-stake.js';
import type { WageringDeps } from '../shared/deps.js';
import { sumOutstandingRoundStake } from './read-round-stakes.js';
import { lockLiveGrants, readPendingProgress, spendGrant, openGrantRound } from './spend-grant.js';
import {
  planGrant,
  strictestMaxBet,
  isPositive,
  splitAcrossGrants,
  sumAllowed,
  EMPTY_GRANT_SPEND,
  sumOf,
  EMPTY_COUNTERS,
} from './split-across-grants.js';

export async function wagerStake(
  deps: WageringDeps,
  tx: DrizzleTx,
  args: BonusWagerArgs,
): Promise<BonusWagerOutcome> {
  const realOnly = isRealMoneyOnlyProduct(args.context.product);
  const locked = await lockLiveGrants(tx, args.userId, args.currency);
  const round = { providerName: args.providerName, externalRoundId: args.externalRoundId };
  const grants = locked.map((grant) => planGrant(grant, args, realOnly));
  const [primary] = grants;

  if (!primary) {
    if (moneyCompare(args.stake, args.realAvailable) > 0) {
      return { ok: false, reason: 'insufficient_bonus', bonusAvailable: MONEY_ZERO };
    }
    return recordUnattributedStake(deps, tx, args);
  }

  const maxBet = realOnly ? null : strictestMaxBet(locked, args.context.product);
  if (maxBet !== null && isPositive(args.stake)) {
    const roundStake = moneyAdd(await sumOutstandingRoundStake(tx, args), args.stake);
    if (moneyCompare(roundStake, maxBet) > 0) {
      return { ok: false, reason: 'max_bet_exceeded', maxBet, roundStake };
    }
  }

  let realLeft = isPositive(args.realAvailable) ? args.realAvailable : MONEY_ZERO;
  const counters = grants.map(({ grant }) => {
    const clamped = clampCounters({
      real: realLeft,
      unlinked: grant.unlinkedCash,
      linked: grant.linkedCash,
    });
    realLeft = moneySubtract(realLeft, moneyAdd(clamped.unlinked, clamped.linked));
    return clamped;
  });

  const spent = splitAcrossGrants({
    stake: args.stake,
    free: realLeft,
    grants: grants.map((plan, i) => ({
      available: {
        unlinked: counters[i]?.unlinked ?? MONEY_ZERO,
        linked: counters[i]?.linked ?? MONEY_ZERO,
        bonus: plan.grant.bonusBalance,
      },
      allowed: plan.allowed,
    })),
    order: primary.settings.freeFundsOrder,
  });
  if (spent === null) {
    if (grants.some((plan) => plan.classRestricted)) {
      const permitted = grants.reduce(
        (sum, plan, i) =>
          moneyAdd(
            sum,
            sumAllowed(
              {
                free: MONEY_ZERO,
                unlinked: counters[i]?.unlinked ?? MONEY_ZERO,
                linked: counters[i]?.linked ?? MONEY_ZERO,
                bonus: plan.grant.bonusBalance,
              },
              plan.allowed,
            ),
          ),
        realLeft,
      );
      return { ok: false, reason: 'restricted_funds', permitted };
    }
    const bonusAvailable = grants
      .filter((plan) => plan.allowed.has('bonus'))
      .reduce((sum, plan) => moneyAdd(sum, plan.grant.bonusBalance), MONEY_ZERO);
    return { ok: false, reason: 'insufficient_bonus', bonusAvailable };
  }

  const pending = await readPendingProgress(
    tx,
    grants.map((plan) => plan.grant.id),
  );
  const attribution = attributeStake(
    grants.map((plan, i) => {
      const own = spent.grants[i] ?? EMPTY_GRANT_SPEND;
      const room = moneySubtract(
        moneySubtract(plan.grant.wageringRequired, plan.grant.wageringProgress),
        pending.get(plan.grant.id) ?? MONEY_ZERO,
      );
      return {
        id: plan.grant.id,
        headroom: isPositive(room) ? room : MONEY_ZERO,
        percent: plan.percent,
        bonusStake: sumOf(own.bonus, sumOf(own.unlinked, own.linked)),
      };
    }),
    spent.free,
  );

  const ownTotal = attribution.reduce((sum, share) => moneyAdd(sum, share.bonusStake), MONEY_ZERO);
  const progressTotal = attribution.reduce(
    (sum, share) => moneyAdd(sum, share.progress),
    MONEY_ZERO,
  );
  if (!isPositive(ownTotal) && !isPositive(progressTotal)) {
    return recordUnattributedStake(deps, tx, args);
  }

  const balanceAfter = new Map(grants.map(({ grant }) => [grant.id, grant.bonusBalance]));
  let attributedTo: PromoGrant['id'] | null = null;
  let bonusSpent = MONEY_ZERO;
  let weightedAmount = MONEY_ZERO;
  for (const [i, share] of attribution.entries()) {
    const plan = grants[i];
    if (!plan) {
      continue;
    }
    const own = spent.grants[i] ?? EMPTY_GRANT_SPEND;
    weightedAmount = sumOf(
      weightedAmount,
      weightedStake(sumOf(share.bonusStake, share.realStake), plan.percent),
    );
    const touched =
      isPositive(share.bonusStake) || isPositive(share.realStake) || isPositive(share.progress);
    if (!touched) {
      continue;
    }
    const after = await spendGrant(
      tx,
      plan.grant.id,
      { free: MONEY_ZERO, ...own },
      counters[i] ?? EMPTY_COUNTERS,
    );
    if (after === null) {
      throw new Error(`bonus grant ${plan.grant.id} refused a stake it was locked to cover`);
    }
    balanceAfter.set(plan.grant.id, after.balanceAfter);
    bonusSpent = sumOf(bonusSpent, own.bonus);
    attributedTo ??= plan.grant.id;

    await tx.insert(promoGrantEntry).values({
      grantId: plan.grant.id,
      userId: args.userId,
      currency: args.currency,
      type: 'stake',
      bonusAmount: `-${own.bonus}`,
      realAmount: sumOf(share.realStake, sumOf(own.unlinked, own.linked)),
      unlinkedAmount: own.unlinked,
      linkedAmount: own.linked,
      wageringDelta: MONEY_ZERO,
      wagerInputs: plan.wagerInputs,
      balanceAfter: after.balanceAfter,
      ...round,
    });
    await openGrantRound(tx, args, { grantId: plan.grant.id, weighted: share.progress });
  }

  const walletCredits =
    (await deps.wagerTracking?.recordWager(tx, {
      userId: args.userId,
      currency: args.currency,
      amount: args.stake,
      weightedAmount: realOnly ? args.stake : weightedAmount,
      realAmount: moneySubtract(args.stake, bonusSpent),
      context: args.context,
      round,
    })) ?? [];

  return {
    ok: true,
    grantId: attributedTo,
    bonusSpent,
    weightedAmount: realOnly ? MONEY_ZERO : weightedAmount,
    bonusBalanceAfter: [...balanceAfter.values()].reduce(sumOf, MONEY_ZERO),
    walletCredits,
  };
}

async function recordUnattributedStake(
  deps: WageringDeps,
  tx: DrizzleTx,
  args: BonusWagerArgs,
): Promise<BonusWagerOutcome> {
  const walletCredits =
    (await deps.wagerTracking?.recordWager(tx, {
      userId: args.userId,
      currency: args.currency,
      amount: args.stake,
      weightedAmount: args.stake,
      realAmount: args.stake,
      context: args.context,
      round: { providerName: args.providerName, externalRoundId: args.externalRoundId },
    })) ?? [];
  return {
    ok: true,
    grantId: null,
    bonusSpent: MONEY_ZERO,
    weightedAmount: MONEY_ZERO,
    bonusBalanceAfter: MONEY_ZERO,
    walletCredits,
  };
}
