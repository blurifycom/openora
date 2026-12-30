import type { BonusRoundBet, BonusSettleArgs } from '@openora/core/contracts';
import { MONEY_ZERO, moneyAdd, moneyCompare, moneyMax, moneySubtract } from '@openora/core/server';
import type { PromoGrant, PromoGrantEntry } from '../schema/index.js';
import { splitAcross, sumSplit, type FundSplit } from './fund-buckets.js';

const isPositive = (amount: string) => moneyCompare(amount, MONEY_ZERO) > 0;

export type RoundStake = {
  grantId: PromoGrant['id'];
  bonusStake: string;
  realStake: string;
  unlinkedStake: string;
  linkedStake: string;
  credited: string;
  bonusReturned: string;
  realReturned: string;
  unlinkedReturned: string;
  linkedReturned: string;
  returnedWhileLive: string;
  hasOlderStake: boolean;
  mayHideReturn: boolean;
  completed: boolean;
};

export type Outstanding = ReturnType<typeof outstandingOf>;

export function outstandingOf(stake: RoundStake) {
  const unlinked = moneySubtract(stake.unlinkedStake, stake.unlinkedReturned);
  const linked = moneySubtract(stake.linkedStake, stake.linkedReturned);
  const realTotal = moneySubtract(stake.realStake, stake.realReturned);
  const free = moneySubtract(realTotal, moneyAdd(unlinked, linked));
  return {
    stake,
    bonus: moneySubtract(stake.bonusStake, stake.bonusReturned),
    unlinked,
    linked,
    free: isPositive(free) ? free : MONEY_ZERO,
    realTotal,
  };
}

const notNegative = (amount: string) => moneyMax(amount, MONEY_ZERO);

export function potsOf(rows: readonly FundSplit[], unattributed: string): string[] {
  return [
    ...rows.map((row) => row.bonus),
    ...rows.map((row) => row.linked),
    ...rows.map((row) => row.unlinked),
    ...rows.map((row) => row.free),
    unattributed,
  ].map(notNegative);
}

export function sliceOf(shares: readonly string[], i: number, count: number): FundSplit {
  return {
    bonus: shares[i] ?? MONEY_ZERO,
    linked: shares[count + i] ?? MONEY_ZERO,
    unlinked: shares[2 * count + i] ?? MONEY_ZERO,
    free: shares[3 * count + i] ?? MONEY_ZERO,
  };
}

export function withHiddenReturns(
  stakes: readonly RoundStake[],
  pots: readonly string[],
  unattributed: string,
): string[] {
  const hidden = stakes
    .filter((stake) => stake.mayHideReturn)
    .map(outstandingOf)
    .reduce((sum, row) => moneyAdd(sum, moneyAdd(row.bonus, row.realTotal)), MONEY_ZERO);
  return [...pots.slice(0, -1), notNegative(moneyAdd(unattributed, hidden))];
}

export function fitsRound(
  funding: readonly string[],
  payable: readonly string[],
  stakes: readonly RoundStake[],
): boolean {
  const own = payable.length - 1;
  const uncertain = funding
    .filter((_, slot) => slot === own || stakes[slot % stakes.length]?.mayHideReturn)
    .reduce(moneyAdd, MONEY_ZERO);
  return fitsPots(funding, payable) && moneyCompare(uncertain, payable[own] ?? MONEY_ZERO) <= 0;
}

export function unattributedOutstanding(args: BonusSettleArgs, attributed: string): string {
  if (args.round) {
    return moneySubtract(moneySubtract(args.round.staked, args.round.reversedBefore), attributed);
  }
  return args.kind === 'bet_reversal' ? moneySubtract(args.amount, attributed) : MONEY_ZERO;
}

export function winShares(
  args: BonusSettleArgs,
  stakes: readonly RoundStake[],
  pots: readonly string[],
): string[] {
  const outstanding = splitAcross(args.amount, pots);
  if (outstanding !== null) {
    return outstanding;
  }
  const staked = stakes.map((stake) =>
    outstandingOf({
      ...stake,
      bonusReturned: MONEY_ZERO,
      realReturned: MONEY_ZERO,
      unlinkedReturned: MONEY_ZERO,
      linkedReturned: MONEY_ZERO,
    }),
  );
  const attributed = staked.reduce((sum, row) => moneyAdd(sum, sumSplit(row)), MONEY_ZERO);
  const unattributed = moneySubtract(args.round?.staked ?? attributed, attributed);
  return (
    splitAcross(args.amount, potsOf(staked, unattributed)) ??
    pots.map((_, i) => (i === pots.length - 1 ? args.amount : MONEY_ZERO))
  );
}

function fitsPots(funding: readonly string[], pots: readonly string[]): boolean {
  return funding.every((amount, i) => moneyCompare(amount, pots[i] ?? MONEY_ZERO) <= 0);
}

export type FundedBet = { placedAt: Date; funding: string[] };
export type FundedRefund = FundedBet & {
  reversedGrants: readonly PromoGrant['id'][];
  potsBefore: readonly string[];
};

export function withoutRefunded(
  bets: readonly FundedBet[],
  refund: FundedRefund,
  stakes: readonly RoundStake[],
): readonly FundedBet[] {
  const hideable = hideableSlots(stakes, refund);
  const earlier = bets.filter((bet) => bet.placedAt.getTime() <= refund.placedAt.getTime());
  const isReturned = (amount: string, slot: number) =>
    moneyCompare(amount, refund.funding[slot] ?? MONEY_ZERO) === 0;
  const isHidden = (slot: number) =>
    slot === hideable.length
      ? hideable.includes(true)
      : hideable[slot] && !isPositive(refund.funding[slot] ?? MONEY_ZERO);
  const refunded =
    earlier.find(({ funding }) => funding.every(isReturned)) ??
    earlier.find(
      ({ funding }) =>
        funding.every((amount, slot) => isReturned(amount, slot) || isHidden(slot)) &&
        fitsPots(funding.slice(0, -1), refund.potsBefore),
    );
  return bets.filter((bet) => bet !== refunded);
}

function hideableSlots(stakes: readonly RoundStake[], refund: FundedRefund): boolean[] {
  const cash = stakes.map(
    ({ grantId, mayHideReturn }) => mayHideReturn && !refund.reversedGrants.includes(grantId),
  );
  return [
    ...stakes.map((stake, i) => cash[i] === true && stake.completed),
    ...cash,
    ...cash,
    ...cash,
  ];
}

const isClosedReturn = ({ type }: Pick<PromoGrantEntry, 'type'>) =>
  type === 'forfeit' || type === 'convert';

function bonusMoved(entry: Pick<PromoGrantEntry, 'type' | 'bonusAmount' | 'realAmount'>): string {
  if (isClosedReturn(entry)) {
    return entry.realAmount;
  }
  return entry.type === 'stake' ? moneySubtract(MONEY_ZERO, entry.bonusAmount) : entry.bonusAmount;
}

function realMoved(entry: Pick<PromoGrantEntry, 'type' | 'realAmount'>): string {
  return isClosedReturn(entry) ? MONEY_ZERO : entry.realAmount;
}

export function belongsTo(
  move: BonusRoundBet,
  entry: Pick<PromoGrantEntry, 'walletTransactionId' | 'createdAt'>,
): boolean {
  return entry.walletTransactionId === null
    ? entry.createdAt.getTime() === move.placedAt.getTime()
    : entry.walletTransactionId === move.transactionId;
}

type MoveEntry = Pick<
  PromoGrantEntry,
  | 'type'
  | 'grantId'
  | 'bonusAmount'
  | 'realAmount'
  | 'unlinkedAmount'
  | 'linkedAmount'
  | 'walletTransactionId'
  | 'createdAt'
>;

function splitsOf(entries: readonly MoveEntry[], stakes: readonly RoundStake[]): FundSplit[] {
  return stakes.map(({ grantId }) =>
    entries
      .filter((entry) => entry.grantId === grantId)
      .reduce<FundSplit>(
        (sum, entry) => ({
          bonus: moneyAdd(sum.bonus, bonusMoved(entry)),
          linked: moneyAdd(sum.linked, entry.linkedAmount),
          unlinked: moneyAdd(sum.unlinked, entry.unlinkedAmount),
          free: moneyAdd(
            sum.free,
            moneySubtract(realMoved(entry), moneyAdd(entry.linkedAmount, entry.unlinkedAmount)),
          ),
        }),
        { bonus: MONEY_ZERO, linked: MONEY_ZERO, unlinked: MONEY_ZERO, free: MONEY_ZERO },
      ),
  );
}

export function potsBefore(
  { placedAt }: Pick<BonusRoundBet, 'placedAt'>,
  { staked, returned }: { staked: readonly MoveEntry[]; returned: readonly MoveEntry[] },
  stakes: readonly RoundStake[],
): string[] {
  const at = placedAt.getTime();
  const placed = splitsOf(
    staked.filter((entry) => entry.createdAt.getTime() <= at),
    stakes,
  );
  const returns = splitsOf(
    returned.filter((entry) => entry.createdAt.getTime() < at),
    stakes,
  );
  const back = potsOf(returns, MONEY_ZERO);
  return potsOf(placed, MONEY_ZERO).map((pot, slot) =>
    moneySubtract(pot, back[slot] ?? MONEY_ZERO),
  );
}

export function moveFunding(
  move: BonusRoundBet,
  entries: readonly MoveEntry[],
  stakes: readonly RoundStake[],
): string[] | null {
  const rows = splitsOf(
    entries.filter((entry) => belongsTo(move, entry)),
    stakes,
  );
  const attributed = rows.reduce((sum, row) => moneyAdd(sum, sumSplit(row)), MONEY_ZERO);
  const unattributed = moneySubtract(move.amount, attributed);
  return moneyCompare(unattributed, MONEY_ZERO) < 0 ? null : potsOf(rows, unattributed);
}
