import {
  type BonusWagerArgs,
  isWagerRtp,
  type BonusFreeFundsOrder,
  MONEY_SCALE,
} from '@openora/core/contracts';
import {
  moneyCompare,
  MONEY_ZERO,
  moneyAdd,
  moneySubtract,
  moneyMin,
  moneyDivide,
  moneyScaleBy,
} from '@openora/core/server';
import type { StakeWagerInputs } from '../../contract/index.js';
import type { PromoGrant } from '../../schema/index.js';
import {
  type FundSplit,
  type FundBucket,
  DEFAULT_FUND_SETTINGS,
  betClass,
  allowedBuckets,
} from '../shared/fund-bucket.js';
import { effectiveContribution, weightedStake } from './weighted-stake.js';

export const isPositive = (amount: string) => moneyCompare(amount, MONEY_ZERO) > 0;

export function sumAllowed(available: FundSplit, allowed: ReadonlySet<FundBucket>): string {
  return [...allowed].reduce((sum, bucket) => moneyAdd(sum, available[bucket]), MONEY_ZERO);
}

type LiveGrant = Pick<
  PromoGrant,
  | 'id'
  | 'grantedAmount'
  | 'bonusBalance'
  | 'unlinkedCash'
  | 'linkedCash'
  | 'wageringRequired'
  | 'wageringProgress'
  | 'terms'
  | 'expiresAt'
  | 'createdAt'
>;

type GrantSpend = Omit<FundSplit, 'free'>;

export const EMPTY_GRANT_SPEND: GrantSpend = {
  unlinked: MONEY_ZERO,
  linked: MONEY_ZERO,
  bonus: MONEY_ZERO,
};

export const EMPTY_COUNTERS = { unlinked: MONEY_ZERO, linked: MONEY_ZERO };

const GRANT_SPEND_ORDER = ['unlinked', 'linked', 'bonus'] as const;

export function planGrant(grant: LiveGrant, args: BonusWagerArgs, realOnly: boolean) {
  const excluded = grant.terms.excludedProducts?.includes(args.context.product) === true;
  const settings = grant.terms.funds ?? DEFAULT_FUND_SETTINGS;
  const mode = grant.terms.contributionMode ?? 'flat';
  const contribution = effectiveContribution({
    rows: grant.terms.weights,
    context: args.context,
    mode,
    referenceEdge: grant.terms.referenceEdge,
  });
  const percent = realOnly ? MONEY_ZERO : contribution.effectivePercent;
  const cls = betClass(args.context, percent);
  const fundRules = realOnly ? DEFAULT_FUND_SETTINGS : settings;
  const allowed = allowedBuckets(fundRules, cls, realOnly || excluded);
  const unrestricted = allowedBuckets(DEFAULT_FUND_SETTINGS, cls, realOnly || excluded);
  const { rtp } = args.context;
  const wagerInputs: StakeWagerInputs = {
    mode,
    rtp: rtp !== undefined && isWagerRtp(rtp) ? rtp : null,
    categoryPercent: contribution.categoryPercent,
    referenceEdge: contribution.referenceEdge,
    effectivePercent: percent,
    profileVersion: grant.terms.weightProfileVersion ?? null,
    betClass: cls,
  };
  return {
    grant,
    settings,
    allowed,
    classRestricted: allowed.size < unrestricted.size,
    percent,
    wagerInputs,
  };
}

export function sumOf(a: string, b: string): string {
  if (moneyCompare(a, MONEY_ZERO) === 0) {
    return b;
  }
  if (moneyCompare(b, MONEY_ZERO) === 0) {
    return a;
  }
  return moneyAdd(a, b);
}

export function strictestMaxBet(
  grants: readonly LiveGrant[],
  product: BonusWagerArgs['context']['product'],
): string | null {
  return grants.reduce<string | null>((strictest, { terms }) => {
    const { maxBet, maxBetExemptProducts } = terms;
    if (maxBet === null || maxBet === undefined || maxBetExemptProducts?.includes(product)) {
      return strictest;
    }
    return strictest === null || moneyCompare(maxBet, strictest) < 0 ? maxBet : strictest;
  }, null);
}

export function splitAcrossGrants(args: {
  stake: string;
  free: string;
  grants: readonly { available: GrantSpend; allowed: ReadonlySet<FundBucket> }[];
  order: BonusFreeFundsOrder;
}): { free: string; grants: GrantSpend[] } | null {
  let remaining = args.stake;
  const take = (available: string) => {
    const taken = moneyCompare(remaining, available) <= 0 ? remaining : available;
    if (!isPositive(taken)) {
      return MONEY_ZERO;
    }
    remaining = moneySubtract(remaining, taken);
    return taken;
  };
  const fromFree = args.order === 'first' ? take(args.free) : MONEY_ZERO;
  const grants = args.grants.map(({ available, allowed }) => {
    const spend: GrantSpend = { ...EMPTY_GRANT_SPEND };
    for (const bucket of GRANT_SPEND_ORDER) {
      if (allowed.has(bucket)) {
        spend[bucket] = take(available[bucket]);
      }
    }
    return spend;
  });
  const free = args.order === 'first' ? fromFree : take(args.free);
  return isPositive(remaining) ? null : { free, grants };
}

const MINOR_UNIT = `0.${'1'.padStart(MONEY_SCALE, '0')}`;

export type AttributionGrant<Id> = {
  id: Id;
  headroom: string;
  percent: string;
  bonusStake: string;
};

export type GrantAttribution<Id> = {
  id: Id;
  bonusStake: string;
  realStake: string;
  progress: string;
};

export function attributeStake<Id>(
  grants: readonly AttributionGrant<Id>[],
  realStake: string,
): GrantAttribution<Id>[] {
  const slots = grants.map((g) => {
    const own = weightedStake(g.bonusStake, g.percent);
    return {
      grant: g,
      realStake: MONEY_ZERO,
      progress: moneyMin(own, g.headroom),
    };
  });

  let remaining = realStake;
  for (const slot of slots) {
    const { headroom, percent } = slot.grant;
    const room = moneySubtract(headroom, slot.progress);
    if (moneyCompare(percent, MONEY_ZERO) <= 0 || moneyCompare(room, MONEY_ZERO) <= 0) {
      continue;
    }
    const weighted = weightedStake(remaining, percent);
    if (moneyCompare(weighted, room) <= 0) {
      slot.progress = moneyAdd(slot.progress, weighted);
      slot.realStake = moneyAdd(slot.realStake, remaining);
      remaining = MONEY_ZERO;
      break;
    }
    const consumed = stakeToFill(room, percent);
    slot.progress = headroom;
    slot.realStake = moneyAdd(slot.realStake, consumed);
    remaining = moneySubtract(remaining, consumed);
  }

  const [first] = slots;
  if (first) {
    first.realStake = moneyAdd(first.realStake, remaining);
  }

  return slots.map(({ grant, realStake: real, progress }) => ({
    id: grant.id,
    bonusStake: grant.bonusStake,
    realStake: real,
    progress,
  }));
}

function stakeToFill(room: string, percent: string): string {
  let stake = moneyDivide(moneyScaleBy(room, '100'), percent);
  while (moneyCompare(weightedStake(stake, percent), room) < 0) {
    stake = moneyAdd(stake, MINOR_UNIT);
  }
  return stake;
}
