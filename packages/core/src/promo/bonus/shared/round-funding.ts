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

function potsOf(rows: readonly FundSplit[], unattributed: string): string[] {
  return [
    ...rows.map((row) => row.bonus),
    ...rows.map((row) => row.linked),
    ...rows.map((row) => row.unlinked),
    ...rows.map((row) => row.free),
    unattributed,
  ].map(notNegative);
}

export function roundPots(rows: readonly FundSplit[], unattributed: string): string[] {
  const pots = potsOf(rows, unattributed);
  const cash = pots.map((pot, slot) => (slot < rows.length ? MONEY_ZERO : pot));
  const overReturned = notNegative(moneySubtract(MONEY_ZERO, unattributed));
  const taken = splitWithin(moneyMin(overReturned, totalOf(cash)), cash, cash);
  return taken === null
    ? pots
    : pots.map((pot, slot) => moneySubtract(pot, taken[slot] ?? MONEY_ZERO));
}

export function sliceOf(shares: readonly string[], i: number, count: number): FundSplit {
  return {
    bonus: shares[i] ?? MONEY_ZERO,
    linked: shares[count + i] ?? MONEY_ZERO,
    unlinked: shares[2 * count + i] ?? MONEY_ZERO,
    free: shares[3 * count + i] ?? MONEY_ZERO,
  };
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

function unrecordedShares(
  refund: BonusRoundRefund,
  entries: readonly MoveEntry[],
  stakes: readonly RoundStake[],
): string[] {
  const seen = entries.filter(
    (entry) => entry.type === 'stake' || (entry.type === 'reversal' && !belongsTo(refund, entry)),
  );
  const pots = potsOf(outstandingAt(refund.placedAt, seen, stakes), MONEY_ZERO);
  return splitAcross(moneyMin(refund.amount, totalOf(pots)), pots) ?? pots;
}

export function unrecordedReturns(
  refunds: readonly BonusRoundRefund[],
  entries: readonly MoveEntry[],
  stakes: readonly RoundStake[],
): MoveEntry[] {
  const recorded = new Set(entries.map(({ walletTransactionId }) => walletTransactionId));
  return refunds
    .filter(({ transactionId }) => !recorded.has(transactionId))
    .reduce<MoveEntry[]>((found, refund) => {
      const own = entries.filter((entry) => entry.type !== 'stake' && belongsTo(refund, entry));
      const shares = unrecordedShares(refund, entries, stakes);
      const left = potsOf(
        outstandingAt(refund.placedAt, [...entries, ...found], stakes),
        MONEY_ZERO,
      );
      const missing = shares.map((share, slot) => moneyMin(share, left[slot] ?? MONEY_ZERO));
      return [
        ...found,
        ...stakes.flatMap(({ grantId, mayHideReturn }, i) => {
          const written = own.filter((entry) => entry.grantId === grantId);
          if (!mayHideReturn || written.some(({ type }) => type === 'reversal')) {
            return [];
          }
          const slice = sliceOf(missing, i, stakes.length);
          return [
            {
              type: 'reversal' as const,
              grantId,
              bonusAmount: written.length > 0 ? MONEY_ZERO : slice.bonus,
              realAmount: moneyAdd(slice.free, moneyAdd(slice.unlinked, slice.linked)),
              unlinkedAmount: slice.unlinked,
              linkedAmount: slice.linked,
              walletTransactionId: refund.transactionId,
              createdAt: refund.placedAt,
            },
          ];
        }),
      ];
    }, []);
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
  const named = new Set(refunds.map(({ reversedTransactionId }) => reversedTransactionId));
  const staked = entries.filter(({ type }) => type === 'stake');
  const returned = entries.filter(
    (entry) =>
      entry.type === 'reversal' ||
      (isClosedReturn(entry) && refunds.some((refund) => belongsTo(refund, entry))),
  );
  const potsAfter = ({ placedAt }: BonusRoundRefund) => {
    const until = (moves: readonly BonusRoundBet[]) =>
      totalOf(
        moves
          .filter((move) => move.placedAt.getTime() <= placedAt.getTime())
          .map((move) => move.amount),
      );
    const rows = outstandingAt(placedAt, [...staked, ...returned], stakes);
    const outstanding = moneySubtract(until(bets), until(refunds));
    return roundPots(rows, moneySubtract(outstanding, totalOf(rows.map(sumSplit))));
  };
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
      isSameAmount(refund) && refund.reversedTransactionId === null
        ? moveFunding(refund, returned, stakes)
        : null;
    const kept = funding ? withoutRefunded(left, { placedAt, funding }) : left;
    const after = potsAfter(refund);
    return kept.filter(
      (bet) => bet.placedAt.getTime() > placedAt.getTime() || fitsPots(bet.funding, after),
    );
  }, candidates);
  return open.find(({ funding }) => fitsPots(funding, pots))?.funding ?? null;
}
