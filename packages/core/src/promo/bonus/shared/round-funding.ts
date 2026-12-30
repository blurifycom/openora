import type { BonusRoundBet, BonusRoundMove, BonusSettleArgs } from '@openora/core/contracts';
import { MONEY_ZERO, moneyAdd, moneyCompare, moneyMax, moneySubtract } from '@openora/core/server';
import type { PromoGrant, PromoGrantEntry } from '../schema/index.js';
import { splitAcross, splitWithin, sumSplit, type FundSplit } from './fund-buckets.js';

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

const isUncertain = (stakes: readonly RoundStake[], slot: number) =>
  slot === 4 * stakes.length || stakes[slot % stakes.length]?.mayHideReturn === true;

function uncertainOf(shares: readonly string[], stakes: readonly RoundStake[]): string[] {
  return shares.map((share, slot) => (isUncertain(stakes, slot) ? share : MONEY_ZERO));
}

const totalOf = (shares: readonly string[]) => shares.reduce(moneyAdd, MONEY_ZERO);

export function withHiddenReturns(
  stakes: readonly RoundStake[],
  pots: readonly string[],
  unattributed: string,
): string[] {
  const closed = pots.slice(0, -1);
  const hidden = totalOf(uncertainOf(closed, stakes));
  return [...closed, notNegative(moneyAdd(unattributed, hidden))];
}

function fitsRound(
  funding: readonly string[],
  payable: readonly string[],
  stakes: readonly RoundStake[],
): boolean {
  const most = payable.at(-1) ?? MONEY_ZERO;
  return (
    funding.every((amount, slot) => moneyCompare(amount, payable[slot] ?? MONEY_ZERO) <= 0) &&
    moneyCompare(totalOf(uncertainOf(funding, stakes)), most) <= 0
  );
}

export function capUncertain(
  shares: readonly string[],
  payable: readonly string[],
  stakes: readonly RoundStake[],
): string[] {
  const uncertain = uncertainOf(shares, stakes);
  const most = payable.at(-1) ?? MONEY_ZERO;
  if (moneyCompare(totalOf(uncertain), most) <= 0) {
    return [...shares];
  }
  const capped = splitWithin(most, uncertain, uncertain) ?? uncertain;
  return shares.map((share, slot) => (isUncertain(stakes, slot) ? (capped[slot] ?? share) : share));
}

export function reversalSplit(
  amount: string,
  { weights, payable }: { weights: readonly string[]; payable: readonly string[] },
  stakes: readonly RoundStake[],
): string[] | null {
  const wanted = splitWithin(amount, weights, payable);
  if (wanted === null) {
    return null;
  }
  const shares = capUncertain(wanted, payable, stakes);
  const left = moneySubtract(amount, totalOf(shares));
  if (!isPositive(left)) {
    return shares;
  }
  const rest = payable.map((pot, slot) =>
    isUncertain(stakes, slot) ? MONEY_ZERO : moneySubtract(pot, shares[slot] ?? MONEY_ZERO),
  );
  const spread = splitWithin(left, rest, rest);
  return spread && shares.map((share, slot) => moneyAdd(share, spread[slot] ?? MONEY_ZERO));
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

type FundedBet = { placedAt: Date; funding: string[] };
type FundedRefund = FundedBet & { reversedGrants: readonly PromoGrant['id'][] };

function withoutRefunded(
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
    earlier.find(({ funding }) =>
      funding.every((amount, slot) => isReturned(amount, slot) || isHidden(slot)),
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

function belongsTo(
  move: BonusRoundBet,
  entry: Pick<PromoGrantEntry, 'walletTransactionId' | 'createdAt'>,
): boolean {
  return entry.walletTransactionId === null
    ? entry.createdAt.getTime() === move.placedAt.getTime()
    : entry.walletTransactionId === move.transactionId;
}

const NO_FUNDS: FundSplit = {
  bonus: MONEY_ZERO,
  linked: MONEY_ZERO,
  unlinked: MONEY_ZERO,
  free: MONEY_ZERO,
};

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
        NO_FUNDS,
      ),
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
  const unattributed = moneySubtract(move.amount, totalOf(rows.map(sumSplit)));
  return moneyCompare(unattributed, MONEY_ZERO) < 0 ? null : potsOf(rows, unattributed);
}

function payableAfter(
  { placedAt }: BonusRoundMove,
  moves: readonly BonusRoundMove[],
  { staked, returned }: { staked: readonly MoveEntry[]; returned: readonly MoveEntry[] },
  stakes: readonly RoundStake[],
): string[] {
  const until = (entries: readonly MoveEntry[]) =>
    splitsOf(
      entries.filter((entry) => entry.createdAt.getTime() <= placedAt.getTime()),
      stakes,
    );
  const back = until(returned);
  const rows = until(staked).map((row, i) => {
    const given = back[i] ?? NO_FUNDS;
    return {
      bonus: moneySubtract(row.bonus, given.bonus),
      linked: moneySubtract(row.linked, given.linked),
      unlinked: moneySubtract(row.unlinked, given.unlinked),
      free: moneySubtract(row.free, given.free),
    };
  });
  const outstanding = moves
    .filter((move) => move.placedAt.getTime() <= placedAt.getTime())
    .reduce(
      (sum, { kind, amount }) =>
        kind === 'bet' ? moneyAdd(sum, amount) : moneySubtract(sum, amount),
      MONEY_ZERO,
    );
  const unattributed = moneySubtract(outstanding, totalOf(rows.map(sumSplit)));
  return withHiddenReturns(stakes, potsOf(rows, unattributed), unattributed);
}

export function openBetFunding(
  amount: string,
  moves: readonly BonusRoundMove[],
  entries: readonly MoveEntry[],
  { stakes, payable }: { stakes: readonly RoundStake[]; payable: readonly string[] },
): string[] | null {
  const isSameAmount = (move: BonusRoundMove) => moneyCompare(move.amount, amount) === 0;
  const refunds = moves.filter(({ kind }) => kind === 'bet_reversal');
  const named = new Set(moves.map(({ reversedTransactionId }) => reversedTransactionId));
  const staked = entries.filter(({ type }) => type === 'stake');
  const returned = entries.filter(
    (entry) =>
      entry.type !== 'stake' &&
      (entry.type === 'reversal' || refunds.some((refund) => belongsTo(refund, entry))),
  );
  const bets = moves
    .filter((move) => move.kind === 'bet' && isSameAmount(move) && !named.has(move.transactionId))
    .flatMap((bet) => {
      const funding = moveFunding(bet, staked, stakes);
      return funding === null ? [] : [{ placedAt: bet.placedAt, funding }];
    });
  const open = refunds.reduce<readonly FundedBet[]>((left, refund) => {
    if (left.length === 0) {
      return left;
    }
    const { placedAt } = refund;
    const funding =
      isSameAmount(refund) && refund.reversedTransactionId === null
        ? moveFunding(refund, returned, stakes)
        : null;
    const reversedGrants = returned
      .filter((entry) => entry.type === 'reversal' && belongsTo(refund, entry))
      .map(({ grantId }) => grantId);
    const kept = funding
      ? withoutRefunded(left, { placedAt, funding, reversedGrants }, stakes)
      : left;
    const after = payableAfter(refund, moves, { staked, returned }, stakes);
    return kept.filter(
      (bet) => bet.placedAt.getTime() > placedAt.getTime() || fitsRound(bet.funding, after, stakes),
    );
  }, bets);
  return open.find(({ funding }) => fitsRound(funding, payable, stakes))?.funding ?? null;
}
