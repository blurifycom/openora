import type {
  BonusRoundBet,
  BonusRoundLedger,
  BonusRoundRefund,
  BonusSettleArgs,
} from '@openora/core/contracts';
import {
  MONEY_ZERO,
  moneyAdd,
  moneyCompare,
  moneyMax,
  moneyMin,
  moneySubtract,
} from '@openora/core/server';
import type { PromoGrant, PromoGrantEntry } from '../schema/index.js';
import { splitAcross, splitWithin, sumSplit, type FundSplit } from './fund-buckets.js';
import { weightedStake } from './wagering-weight.js';

const isPositive = (amount: string) => moneyCompare(amount, MONEY_ZERO) > 0;

export type RoundStake = {
  grantId: PromoGrant['id'];
  bonusStake: string;
  realStake: string;
  unlinkedStake: string;
  linkedStake: string;
  credited: string;
  highestPercent: string;
  bonusReturned: string;
  realReturned: string;
  unlinkedReturned: string;
  linkedReturned: string;
  returnedWhileLive: string;
  hasOlderStake: boolean;
  mayHideReturn: boolean;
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

const totalOf = (shares: readonly string[]) => shares.reduce(moneyAdd, MONEY_ZERO);

const notNegative = (amount: string) => moneyMax(amount, MONEY_ZERO);

const slotsOf = (rows: readonly FundSplit[]) => [
  ...rows.map((row) => row.bonus),
  ...rows.map((row) => row.linked),
  ...rows.map((row) => row.unlinked),
  ...rows.map((row) => row.free),
];

function potsOf(rows: readonly FundSplit[], unattributed: string): string[] {
  return [...slotsOf(rows), unattributed].map(notNegative);
}

export function roundPots(rows: readonly FundSplit[], outstanding: string): string[] {
  const attributed = totalOf(potsOf(rows, MONEY_ZERO));
  return potsOf(rows, moneySubtract(outstanding, attributed));
}

export function sliceOf(shares: readonly string[], i: number, count: number): FundSplit {
  return {
    bonus: shares[i] ?? MONEY_ZERO,
    linked: shares[count + i] ?? MONEY_ZERO,
    unlinked: shares[2 * count + i] ?? MONEY_ZERO,
    free: shares[3 * count + i] ?? MONEY_ZERO,
  };
}

export function roundOutstanding({ round, kind, amount }: BonusSettleArgs): string {
  if (round) {
    return moneySubtract(round.staked, round.reversedBefore);
  }
  return kind === 'bet_reversal' ? amount : MONEY_ZERO;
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
  return (
    splitAcross(args.amount, roundPots(staked, args.round?.staked ?? MONEY_ZERO)) ??
    pots.map((_, i) => (i === pots.length - 1 ? args.amount : MONEY_ZERO))
  );
}

type FundedBet = { placedAt: Date; funding: string[] };

function withoutRefunded(bets: readonly FundedBet[], refund: FundedBet): readonly FundedBet[] {
  const refunded = bets.find(
    ({ placedAt, funding }) =>
      placedAt.getTime() <= refund.placedAt.getTime() &&
      funding.every(
        (amount, slot) => moneyCompare(amount, refund.funding[slot] ?? MONEY_ZERO) === 0,
      ),
  );
  return bets.filter((bet) => bet !== refunded);
}

const fitsPots = (funding: readonly string[], pots: readonly string[]) =>
  funding.every((amount, slot) => moneyCompare(amount, pots[slot] ?? MONEY_ZERO) <= 0);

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

export type MoveEntry = Pick<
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

function lessSplit(from: FundSplit, taken: FundSplit): FundSplit {
  return {
    bonus: moneySubtract(from.bonus, taken.bonus),
    linked: moneySubtract(from.linked, taken.linked),
    unlinked: moneySubtract(from.unlinked, taken.unlinked),
    free: moneySubtract(from.free, taken.free),
  };
}

function outstandingAt(
  at: Date,
  entries: readonly MoveEntry[],
  stakes: readonly RoundStake[],
): FundSplit[] {
  const earlier = entries.filter((entry) => entry.createdAt.getTime() <= at.getTime());
  const returned = splitsOf(
    earlier.filter(({ type }) => type !== 'stake'),
    stakes,
  );
  return splitsOf(
    earlier.filter(({ type }) => type === 'stake'),
    stakes,
  ).map((row, i) => lessSplit(row, returned[i] ?? NO_FUNDS));
}

function returnsOf(
  refunds: readonly BonusRoundRefund[],
  entries: readonly MoveEntry[],
): MoveEntry[] {
  return entries.filter(
    (entry) =>
      entry.type === 'reversal' ||
      (isClosedReturn(entry) && refunds.some((refund) => belongsTo(refund, entry))),
  );
}

function entriesOf(
  shares: readonly string[],
  { transactionId, placedAt }: BonusRoundRefund,
  stakes: readonly RoundStake[],
): MoveEntry[] {
  return stakes.map(({ grantId }, i) => {
    const slice = sliceOf(shares, i, stakes.length);
    return {
      type: 'reversal' as const,
      grantId,
      bonusAmount: slice.bonus,
      realAmount: moneyAdd(slice.free, moneyAdd(slice.unlinked, slice.linked)),
      unlinkedAmount: slice.unlinked,
      linkedAmount: slice.linked,
      walletTransactionId: transactionId,
      createdAt: placedAt,
    };
  });
}

function leftOut(
  refunds: readonly BonusRoundRefund[],
  entries: readonly MoveEntry[],
  stakes: readonly RoundStake[],
): MoveEntry[] {
  const isOwn = (entry: MoveEntry) =>
    entry.type !== 'stake' && refunds.some((refund) => belongsTo(refund, entry));
  const own = entries.filter(isOwn);
  const written = stakes.map(({ grantId, mayHideReturn }) => {
    const types = own.filter((entry) => entry.grantId === grantId).map(({ type }) => type);
    const isLive = types.includes('reversal');
    return { grantId, isLive, hidesCash: mayHideReturn && !isLive, isEmpty: types.length === 0 };
  });
  const live = new Set(written.filter(({ isLive }) => isLive).map(({ grantId }) => grantId));
  const seen = entries.filter(
    (entry) => entry.type === 'stake' || (entry.type === 'reversal' && !isOwn(entry)),
  );
  return refunds.reduce<{ seen: MoveEntry[]; left: MoveEntry[] }>(
    (known, refund) => {
      const pots = potsOf(outstandingAt(refund.placedAt, known.seen, stakes), MONEY_ZERO);
      const shares = splitAcross(moneyMin(refund.amount, totalOf(pots)), pots) ?? pots;
      const missing = shares.map((share, slot) => {
        const grant = written[slot % stakes.length];
        const isMissing = grant?.hidesCash && (slot >= stakes.length || grant.isEmpty);
        return isMissing ? share : MONEY_ZERO;
      });
      const returned = entriesOf(shares, refund, stakes).filter(({ grantId }) => live.has(grantId));
      return {
        seen: [...known.seen, ...returned],
        left: [...known.left, ...entriesOf(missing, refund, stakes)],
      };
    },
    { seen, left: [] },
  ).left;
}

function takenWhere(
  amount: string,
  pots: readonly string[],
  isTaken: (slot: number) => boolean,
): string[] {
  const open = pots.map((pot, slot) => (isTaken(slot) ? pot : MONEY_ZERO));
  const taken = splitWithin(moneyMin(amount, totalOf(open)), open, open) ?? open;
  return pots.map((pot, slot) => moneySubtract(pot, taken[slot] ?? MONEY_ZERO));
}

function reconciled(
  rows: readonly FundSplit[],
  outstandingAfter: string,
  isNamed: (slot: number) => boolean,
): string[] {
  const ownCash = moneySubtract(outstandingAfter, totalOf(rows.map(sumSplit)));
  const order: ((slot: number) => boolean)[] = [
    isNamed,
    (slot) => slot === 4 * rows.length,
    (slot) => slot >= rows.length,
    () => true,
  ];
  return order.reduce(
    (pots, isTaken) =>
      takenWhere(notNegative(moneySubtract(totalOf(pots), outstandingAfter)), pots, isTaken),
    potsOf(rows, ownCash),
  );
}

export function unrecordedReturns(
  refunds: readonly BonusRoundRefund[],
  entries: readonly MoveEntry[],
  stakes: readonly RoundStake[],
): MoveEntry[] {
  const recorded = new Set(entries.map(({ walletTransactionId }) => walletTransactionId));
  const staked = entries.filter(({ type }) => type === 'stake');
  const returned = returnsOf(refunds, entries);
  const older = refunds.filter(({ transactionId }) => !recorded.has(transactionId));
  const times = [...new Set(older.map(({ placedAt }) => placedAt.getTime()))];
  return times.reduce<MoveEntry[]>((found, time) => {
    const group = older.filter(({ placedAt }) => placedAt.getTime() === time);
    const last = group.at(-1);
    if (!last) {
      return found;
    }
    const known = [...found, ...leftOut(group, entries, stakes)];
    const rows = outstandingAt(last.placedAt, [...staked, ...returned, ...known], stakes);
    const fundings = group.flatMap(({ reversedBet }) =>
      reversedBet ? [moveFunding(reversedBet, staked, stakes) ?? []] : [],
    );
    const left = reconciled(rows, last.outstandingAfter, (slot) =>
      fundings.some((funding) => isPositive(funding[slot] ?? MONEY_ZERO)),
    );
    const excess = slotsOf(rows).map((amount, slot) =>
      moneySubtract(amount, left[slot] ?? MONEY_ZERO),
    );
    return [...known, ...entriesOf(excess, last, stakes)];
  }, []);
}

export function earnedAtMost({ bonus, realTotal, stake }: Outstanding, returned: string): string {
  const left = notNegative(moneySubtract(moneyAdd(bonus, realTotal), returned));
  return weightedStake(left, stake.highestPercent);
}

export function withReturns(
  stakes: readonly RoundStake[],
  returns: readonly MoveEntry[],
): RoundStake[] {
  const rows = splitsOf(returns, stakes);
  return stakes.map((stake, i) => {
    const { bonus, linked, unlinked, free } = rows[i] ?? NO_FUNDS;
    return {
      ...stake,
      bonusReturned: moneyAdd(stake.bonusReturned, bonus),
      realReturned: moneyAdd(stake.realReturned, moneyAdd(free, moneyAdd(unlinked, linked))),
      unlinkedReturned: moneyAdd(stake.unlinkedReturned, unlinked),
      linkedReturned: moneyAdd(stake.linkedReturned, linked),
    };
  });
}

export function openBetFunding(
  amount: string,
  { bets = [], refunds = [] }: Pick<BonusRoundLedger, 'bets' | 'refunds'>,
  entries: readonly MoveEntry[],
  { stakes, pots }: { stakes: readonly RoundStake[]; pots: readonly string[] },
): string[] | null {
  const isSameAmount = (move: BonusRoundBet) => moneyCompare(move.amount, amount) === 0;
  const named = new Set(refunds.map(({ reversedBet }) => reversedBet?.transactionId));
  const staked = entries.filter(({ type }) => type === 'stake');
  const returned = returnsOf(refunds, entries);
  const candidates = bets
    .filter((bet) => isSameAmount(bet) && !named.has(bet.transactionId))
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
      isSameAmount(refund) && refund.reversedBet === null
        ? moveFunding(refund, returned, stakes)
        : null;
    const kept = funding ? withoutRefunded(left, { placedAt, funding }) : left;
    const rows = outstandingAt(placedAt, [...staked, ...returned], stakes);
    const after = roundPots(rows, refund.outstandingAfter);
    return kept.filter(
      (bet) => bet.placedAt.getTime() > placedAt.getTime() || fitsPots(bet.funding, after),
    );
  }, candidates);
  return open.find(({ funding }) => fitsPots(funding, pots))?.funding ?? null;
}
