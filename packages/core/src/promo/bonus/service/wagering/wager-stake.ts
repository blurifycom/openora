import type { BonusWagerArgs, BonusWagerOutcome } from '@openora/core/contracts';
import {
  moneyIsPositive,
  type DrizzleTx,
  moneyCompare,
  MONEY_ZERO,
  moneyAdd,
  moneySubtract,
  foldAsync,
} from '@openora/core/server';
import { isRealMoneyOnlyProduct } from '../../contract/index.js';
import { type PromoGrant, promoGrantEntry } from '../../schema/index.js';
import { clampCounters } from '../shared/fund-bucket.js';
import {
  attributeStake,
  planGrant,
  strictestMaxBet,
  splitAcrossGrants,
  sumAllowed,
  EMPTY_GRANT_SPEND,
  sumOf,
  EMPTY_COUNTERS,
} from './split-across-grants.js';
import { weightedStake } from './weighted-stake.js';
import type { WageringDeps } from '../shared/deps.js';
import { sumOutstandingRoundStake } from './read-round-stakes.js';
import { lockLiveGrants, readPendingProgress, spendGrant, openGrantRound } from './spend-grant.js';

type PlannedGrant = ReturnType<typeof planGrant>;

type GrantCounters = ReturnType<typeof clampCounters>;

type StakeSplit = NonNullable<ReturnType<typeof splitAcrossGrants>>;

type StakeShares = {
  grants: PlannedGrant[];
  counters: GrantCounters[];
  spent: StakeSplit;
  attribution: ReturnType<typeof attributeStake>;
};

export async function wagerStake(
  deps: WageringDeps,
  tx: DrizzleTx,
  args: BonusWagerArgs,
): Promise<BonusWagerOutcome> {
  const realOnly = isRealMoneyOnlyProduct(args.context.product);
  const locked = await lockLiveGrants(tx, args.userId, args.currency);
  const grants = locked.map((grant) => planGrant(grant, args, realOnly));
  const [primary] = grants;

  if (!primary) {
    if (moneyCompare(args.stake, args.realAvailable) > 0) {
      return { ok: false, reason: 'insufficient_bonus', bonusAvailable: MONEY_ZERO };
    }
    return recordUnattributedStake(deps, tx, args);
  }

  const maxBet = realOnly ? null : strictestMaxBet(locked, args.context.product);
  const overMaxBet = await checkMaxBet(tx, args, maxBet);
  if (overMaxBet) {
    return overMaxBet;
  }

  const { counters, realLeft } = clampGrantCounters(grants, args.realAvailable);
  const spent = splitAcrossGrants({
    stake: args.stake,
    free: realLeft,
    grants: grants.map((plan, i) => ({
      available: availableOf(plan, counters[i]),
      allowed: plan.allowed,
    })),
    order: primary.settings.freeFundsOrder,
  });
  if (spent === null) {
    return refuseStake(grants, counters, realLeft);
  }

  const attribution = await attributeShares(tx, grants, spent);
  const ownTotal = attribution.reduce((sum, share) => moneyAdd(sum, share.bonusStake), MONEY_ZERO);
  const progressTotal = attribution.reduce(
    (sum, share) => moneyAdd(sum, share.progress),
    MONEY_ZERO,
  );
  if (!moneyIsPositive(ownTotal) && !moneyIsPositive(progressTotal)) {
    return recordUnattributedStake(deps, tx, args);
  }

  const { balanceAfter, attributedTo, bonusSpent, weightedAmount } = await spendShares(tx, args, {
    grants,
    counters,
    spent,
    attribution,
  });

  const walletCredits =
    (await deps.wagerTracking?.recordWager(tx, {
      userId: args.userId,
      currency: args.currency,
      amount: args.stake,
      weightedAmount: realOnly ? args.stake : weightedAmount,
      realAmount: moneySubtract(args.stake, bonusSpent),
      context: args.context,
      round: { providerName: args.providerName, externalRoundId: args.externalRoundId },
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

async function checkMaxBet(
  tx: DrizzleTx,
  args: BonusWagerArgs,
  maxBet: string | null,
): Promise<BonusWagerOutcome | null> {
  if (maxBet === null || !moneyIsPositive(args.stake)) {
    return null;
  }
  const roundStake = moneyAdd(await sumOutstandingRoundStake(tx, args), args.stake);
  return moneyCompare(roundStake, maxBet) > 0
    ? { ok: false, reason: 'max_bet_exceeded', maxBet, roundStake }
    : null;
}

function clampGrantCounters(grants: PlannedGrant[], realAvailable: string) {
  return grants.reduce<{ counters: GrantCounters[]; realLeft: string }>(
    ({ counters, realLeft }, { grant }) => {
      const clamped = clampCounters({
        real: realLeft,
        unlinked: grant.unlinkedCash,
        linked: grant.linkedCash,
      });
      return {
        counters: [...counters, clamped],
        realLeft: moneySubtract(realLeft, moneyAdd(clamped.unlinked, clamped.linked)),
      };
    },
    { counters: [], realLeft: moneyIsPositive(realAvailable) ? realAvailable : MONEY_ZERO },
  );
}

function availableOf(plan: PlannedGrant, counters: GrantCounters | undefined) {
  return {
    unlinked: counters?.unlinked ?? MONEY_ZERO,
    linked: counters?.linked ?? MONEY_ZERO,
    bonus: plan.grant.bonusBalance,
  };
}

function refuseStake(
  grants: PlannedGrant[],
  counters: GrantCounters[],
  realLeft: string,
): BonusWagerOutcome {
  if (grants.some((plan) => plan.classRestricted)) {
    const permitted = grants.reduce(
      (sum, plan, i) =>
        moneyAdd(
          sum,
          sumAllowed({ free: MONEY_ZERO, ...availableOf(plan, counters[i]) }, plan.allowed),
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

async function attributeShares(tx: DrizzleTx, grants: PlannedGrant[], spent: StakeSplit) {
  const pending = await readPendingProgress(
    tx,
    grants.map((plan) => plan.grant.id),
  );
  return attributeStake(
    grants.map((plan, i) => {
      const own = spent.grants[i] ?? EMPTY_GRANT_SPEND;
      const room = moneySubtract(
        moneySubtract(plan.grant.wageringRequired, plan.grant.wageringProgress),
        pending.get(plan.grant.id) ?? MONEY_ZERO,
      );
      return {
        id: plan.grant.id,
        headroom: moneyIsPositive(room) ? room : MONEY_ZERO,
        percent: plan.percent,
        bonusStake: sumOf(own.bonus, sumOf(own.unlinked, own.linked)),
      };
    }),
    spent.free,
  );
}

type SpentTotals = {
  balanceAfter: Map<PromoGrant['id'], string>;
  attributedTo: PromoGrant['id'] | null;
  bonusSpent: string;
  weightedAmount: string;
};

async function spendShares(
  tx: DrizzleTx,
  args: BonusWagerArgs,
  { grants, counters, spent, attribution }: StakeShares,
) {
  const seed: SpentTotals = {
    balanceAfter: new Map(grants.map(({ grant }) => [grant.id, grant.bonusBalance])),
    attributedTo: null,
    bonusSpent: MONEY_ZERO,
    weightedAmount: MONEY_ZERO,
  };
  return foldAsync(attribution.entries(), {
    seed,
    step: async (totals, [i, share]) => {
      const plan = grants[i];
      if (!plan) {
        return totals;
      }
      const own = spent.grants[i] ?? EMPTY_GRANT_SPEND;
      const weightedAmount = sumOf(
        totals.weightedAmount,
        weightedStake(sumOf(share.bonusStake, share.realStake), plan.percent),
      );
      const touched =
        moneyIsPositive(share.bonusStake) ||
        moneyIsPositive(share.realStake) ||
        moneyIsPositive(share.progress);
      if (!touched) {
        return { ...totals, weightedAmount };
      }
      const balance = await recordGrantSpend(tx, args, {
        plan,
        own,
        share,
        counters: counters[i] ?? EMPTY_COUNTERS,
      });
      return {
        balanceAfter: new Map([...totals.balanceAfter, [plan.grant.id, balance]]),
        attributedTo: totals.attributedTo ?? plan.grant.id,
        bonusSpent: sumOf(totals.bonusSpent, own.bonus),
        weightedAmount,
      };
    },
  });
}

async function recordGrantSpend(
  tx: DrizzleTx,
  args: BonusWagerArgs,
  {
    plan,
    own,
    share,
    counters,
  }: {
    plan: PlannedGrant;
    own: StakeSplit['grants'][number];
    share: StakeShares['attribution'][number];
    counters: { unlinked: string; linked: string };
  },
) {
  const after = await spendGrant(tx, plan.grant.id, { free: MONEY_ZERO, ...own }, counters);
  if (after === null) {
    throw new Error(`bonus grant ${plan.grant.id} refused a stake it was locked to cover`);
  }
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
    providerName: args.providerName,
    externalRoundId: args.externalRoundId,
  });
  await openGrantRound(tx, args, { grantId: plan.grant.id, weighted: share.progress });
  return after.balanceAfter;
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
