import { type BonusWagerArgs, isWagerRtp, type BonusFreeFundsOrder } from '@openora/core/contracts';
import { moneyCompare, MONEY_ZERO, moneyAdd, moneySubtract } from '@openora/core/server';
import type { StakeWagerInputs } from '../../contract/index.js';
import type { PromoGrant } from '../../schema/index.js';
import {
  type FundSplit,
  type FundBucket,
  DEFAULT_FUND_SETTINGS,
  betClass,
  allowedBuckets,
} from '../shared/fund-bucket.js';
import { effectiveContribution } from './weighted-stake.js';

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
