import {
  type BonusWagerArgs,
  isWagerRtp,
  type BonusFreeFundsOrder,
  MONEY_SCALE,
} from '@openora/core/contracts';
import {
  moneyIsPositive,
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

function takeFrom(remaining: string, available: string) {
  const taken = moneyCompare(remaining, available) <= 0 ? remaining : available;
  return moneyIsPositive(taken)
    ? { taken, rest: moneySubtract(remaining, taken) }
    : { taken: MONEY_ZERO, rest: remaining };
}

type GrantPots = { available: GrantSpend; allowed: ReadonlySet<FundBucket> };

function drawGrant(remaining: string, { available, allowed }: GrantPots) {
  return GRANT_SPEND_ORDER.reduce(
    (drawn, bucket) => {
      if (!allowed.has(bucket)) {
        return drawn;
      }
      const { taken, rest } = takeFrom(drawn.rest, available[bucket]);
      return { rest, spend: { ...drawn.spend, [bucket]: taken } };
    },
    { rest: remaining, spend: EMPTY_GRANT_SPEND },
  );
}

export function splitAcrossGrants(args: {
  stake: string;
  free: string;
  grants: readonly GrantPots[];
  order: BonusFreeFundsOrder;
}): { free: string; grants: GrantSpend[] } | null {
  const freeFirst =
    args.order === 'first'
      ? takeFrom(args.stake, args.free)
      : { taken: MONEY_ZERO, rest: args.stake };
  const drawn = args.grants.reduce<{ rest: string; grants: GrantSpend[] }>(
    (state, grant) => {
      const { rest, spend } = drawGrant(state.rest, grant);
      return { rest, grants: [...state.grants, spend] };
    },
    { rest: freeFirst.rest, grants: [] },
  );
  const freeLast =
    args.order === 'first'
      ? { taken: freeFirst.taken, rest: drawn.rest }
      : takeFrom(drawn.rest, args.free);
  return moneyIsPositive(freeLast.rest) ? null : { free: freeLast.taken, grants: drawn.grants };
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

type Slot<Id> = { grant: AttributionGrant<Id>; realStake: string; progress: string };

function fillSlot<Id>(slot: Slot<Id>, remaining: string) {
  const { headroom, percent } = slot.grant;
  const room = moneySubtract(headroom, slot.progress);
  if (moneyCompare(percent, MONEY_ZERO) <= 0 || moneyCompare(room, MONEY_ZERO) <= 0) {
    return { slot, remaining, full: false };
  }
  const weighted = weightedStake(remaining, percent);
  if (moneyCompare(weighted, room) <= 0) {
    return {
      slot: {
        ...slot,
        progress: moneyAdd(slot.progress, weighted),
        realStake: moneyAdd(slot.realStake, remaining),
      },
      remaining: MONEY_ZERO,
      full: true,
    };
  }
  const consumed = stakeToFill(room, percent);
  return {
    slot: { ...slot, progress: headroom, realStake: moneyAdd(slot.realStake, consumed) },
    remaining: moneySubtract(remaining, consumed),
    full: false,
  };
}

export function attributeStake<Id>(
  grants: readonly AttributionGrant<Id>[],
  realStake: string,
): GrantAttribution<Id>[] {
  const slots: Slot<Id>[] = grants.map((grant) => ({
    grant,
    realStake: MONEY_ZERO,
    progress: moneyMin(weightedStake(grant.bonusStake, grant.percent), grant.headroom),
  }));
  const filled = slots.reduce<{ slots: Slot<Id>[]; remaining: string; full: boolean }>(
    (state, slot) => {
      if (state.full) {
        return { ...state, slots: [...state.slots, slot] };
      }
      const next = fillSlot(slot, state.remaining);
      return { ...next, slots: [...state.slots, next.slot] };
    },
    { slots: [], remaining: realStake, full: false },
  );

  return filled.slots.map(({ grant, realStake: real, progress }, index) => ({
    id: grant.id,
    bonusStake: grant.bonusStake,
    realStake: index === 0 ? moneyAdd(real, filled.remaining) : real,
    progress,
  }));
}

function stakeToFill(room: string, percent: string): string {
  const stake = moneyDivide(moneyScaleBy(room, '100'), percent);
  return moneyCompare(weightedStake(stake, percent), room) < 0
    ? moneyAdd(stake, MINOR_UNIT)
    : stake;
}
