import {
  MONEY_ZERO,
  moneyMin,
  moneyAdd,
  moneyCompare,
  moneyFloorToScale,
  moneyMultiplyDivide,
  moneySubtract,
} from '@openora/core/server';
import type {
  BonusBetClass,
  BonusFundSettings,
  BonusGrantSource,
  BonusRolloverBase,
  WagerContext,
} from '@openora/core/contracts';
import { grantAmountFor } from './grant-amount.js';

export type FundSplit = { free: string; unlinked: string; linked: string; bonus: string };
export type FundBucket = keyof FundSplit;

export const DEFAULT_FUND_SETTINGS: BonusFundSettings = {
  rolloverBase: 'bonus',
  existingBalance: 'free',
  freeFundsOrder: 'first',
  dustThresholdUsd: '0.01',
  decimals: 18,
};

const EMPTY_SPLIT: FundSplit = {
  free: MONEY_ZERO,
  unlinked: MONEY_ZERO,
  linked: MONEY_ZERO,
  bonus: MONEY_ZERO,
};

const RESIDUE_ORDER: readonly FundBucket[] = ['bonus', 'linked', 'unlinked', 'free'];

export function depositBuckets(args: {
  deposit: string;
  matchPercent: string;
  maxGrantAmount: string;
  decimals: number;
}): { bonus: string; linked: string; unlinked: string } {
  const bonus = moneyFloorToScale(
    grantAmountFor(args.deposit, args.matchPercent, args.maxGrantAmount),
    args.decimals,
  );
  const matched = moneyMultiplyDivide(bonus, '100', args.matchPercent);
  const linked = moneyFloorToScale(moneyMin(args.deposit, matched), args.decimals);
  return { bonus, linked, unlinked: moneySubtract(args.deposit, linked) };
}

export function wageringBase(
  base: BonusRolloverBase,
  buckets: { bonus: string; linked: string },
): string {
  return base === 'bonus' ? buckets.bonus : moneyAdd(buckets.bonus, buckets.linked);
}

export function clampCounters(args: { real: string; unlinked: string; linked: string }): {
  unlinked: string;
  linked: string;
} {
  const real = moneyCompare(args.real, MONEY_ZERO) > 0 ? args.real : MONEY_ZERO;
  const linked = moneyMin(args.linked, real);
  const unlinked = moneyMin(args.unlinked, moneySubtract(real, linked));
  return { unlinked, linked };
}

export function grantLocks(
  source: BonusGrantSource,
  terms: { funds?: Pick<BonusFundSettings, 'lockWithdrawals'> | undefined },
): boolean {
  return terms.funds?.lockWithdrawals ?? source === 'deposit';
}

export function splitLocked(
  real: string,
  grants: readonly { unlinked: string; linked: string }[],
): { locked: string; free: string } {
  const counters = clampCounters({
    real,
    unlinked: grants.reduce((sum, grant) => moneyAdd(sum, grant.unlinked), MONEY_ZERO),
    linked: grants.reduce((sum, grant) => moneyAdd(sum, grant.linked), MONEY_ZERO),
  });
  const locked = moneyAdd(counters.unlinked, counters.linked);
  const free = moneySubtract(real, locked);
  return { locked, free: moneyCompare(free, MONEY_ZERO) > 0 ? free : MONEY_ZERO };
}

export function lockedFundsOf(
  real: string,
  grants: readonly {
    source: BonusGrantSource;
    terms: { funds?: Pick<BonusFundSettings, 'lockWithdrawals'> | undefined };
    unlinked: string;
    linked: string;
  }[],
): { locked: string; free: string } {
  return splitLocked(
    real,
    grants.filter((grant) => grantLocks(grant.source, grant.terms)),
  );
}

export function betClass(context: WagerContext, effectivePercent: string): BonusBetClass {
  if (context.product === 'pvp') {
    return 'pvp';
  }
  return moneyCompare(effectivePercent, MONEY_ZERO) > 0 ? 'contributing' : 'zero';
}

const GRANT_BUCKETS = ['unlinked', 'linked', 'bonus'] as const satisfies readonly FundBucket[];

export function allowedBuckets(
  settings: BonusFundSettings,
  cls: BonusBetClass,
  bonusExcluded: boolean,
): ReadonlySet<FundBucket> {
  const allowed = new Set<FundBucket>([
    'free',
    ...(settings.betClassBuckets?.[cls] ?? GRANT_BUCKETS),
  ]);
  if (bonusExcluded) {
    allowed.delete('bonus');
  }
  return allowed;
}

export function splitReturn(amount: string, paid: FundSplit): FundSplit {
  const shares = splitAcross(
    amount,
    RESIDUE_ORDER.map((bucket) => paid[bucket]),
  );
  if (shares === null) {
    return { ...EMPTY_SPLIT, free: amount };
  }
  const [bonus, linked, unlinked, free] = shares as [string, string, string, string];
  return { free, unlinked, linked, bonus };
}

export function splitAcross(amount: string, pots: readonly string[]): string[] | null {
  const total = pots.reduce((sum, pot) => moneyAdd(sum, pot), MONEY_ZERO);
  if (moneyCompare(total, MONEY_ZERO) <= 0) {
    return null;
  }
  const shares = pots.map((pot) =>
    moneyCompare(pot, MONEY_ZERO) > 0 ? moneyMultiplyDivide(amount, pot, total) : MONEY_ZERO,
  );
  const residue = moneySubtract(
    amount,
    shares.reduce((sum, share) => moneyAdd(sum, share), MONEY_ZERO),
  );
  const target = pots.findIndex((pot) => moneyCompare(pot, MONEY_ZERO) > 0);
  return shares.map((share, i) => (i === target ? moneyAdd(share, residue) : share));
}

export function splitWithin(
  amount: string,
  weights: readonly string[],
  pots: readonly string[],
): string[] | null {
  const wanted = splitAcross(amount, weights);
  if (wanted === null) {
    return null;
  }
  const taken = pots.map((pot, i) => moneyMin(wanted[i] ?? MONEY_ZERO, pot));
  const left = moneySubtract(amount, taken.reduce(moneyAdd, MONEY_ZERO));
  if (moneyCompare(left, MONEY_ZERO) <= 0) {
    return taken;
  }
  const rest = pots.map((pot, i) => moneySubtract(pot, taken[i] ?? MONEY_ZERO));
  const spread = splitWithin(left, rest, rest);
  return spread && taken.map((share, i) => moneyAdd(share, spread[i] ?? MONEY_ZERO));
}

export function sumSplit(split: FundSplit): string {
  return moneyAdd(moneyAdd(split.free, split.unlinked), moneyAdd(split.linked, split.bonus));
}

export function isDepleted(total: string, dust: string): boolean {
  return moneyCompare(total, MONEY_ZERO) <= 0 || moneyCompare(total, dust) < 0;
}
