import type {
  BonusSettleArgs,
  BonusSettleOutcome,
  BonusCloseRoundArgs,
  BonusCompletion,
} from '@openora/core/contracts';
import {
  moneyIsPositive,
  type DrizzleTx,
  withAdvisoryXactLock,
  MONEY_ZERO,
  moneyAdd,
  moneyCompare,
  moneySubtract,
  foldAsync,
} from '@openora/core/server';
import { type PromoGrant, promoGrantEntry } from '../../schema/index.js';
import { splitAcross, type FundSplit } from '../shared/fund-bucket.js';
import { bonusLocks } from '../shared/bonus-locks.js';
import type { WageringDeps } from '../shared/deps.js';
import { readRoundStakes, outstandingOf, type Outstanding } from './read-round-stakes.js';
import { resolveGrants } from './resolve-grants.js';
import {
  reverseGrantRound,
  creditGrantBonus,
  readGrantStatus,
  readGrantBalance,
} from './reverse-grant-round.js';
import { settleGrantRounds, lockRoundGrants } from './settle-grant-rounds.js';

async function reverseWagerTracking(
  deps: WageringDeps,
  tx: DrizzleTx,
  args: BonusSettleArgs,
  realAmount: string,
) {
  if (!moneyIsPositive(realAmount)) {
    return;
  }
  await deps.wagerTracking?.reverseWager?.(tx, {
    userId: args.userId,
    currency: args.currency,
    round: { providerName: args.providerName, externalRoundId: args.externalRoundId },
    realAmount,
  });
}

async function closeWagerTracking(deps: WageringDeps, tx: DrizzleTx, args: BonusCloseRoundArgs) {
  await deps.wagerTracking?.closeRound?.(tx, {
    userId: args.userId,
    currency: args.currency,
    round: { providerName: args.providerName, externalRoundId: args.externalRoundId },
  });
}

async function recordWinTracking(
  deps: WageringDeps,
  tx: DrizzleTx,
  args: BonusSettleArgs,
  realAmount: string,
) {
  if (!moneyIsPositive(realAmount)) {
    return;
  }
  await deps.wagerTracking?.recordWin?.(tx, {
    userId: args.userId,
    currency: args.currency,
    round: { providerName: args.providerName, externalRoundId: args.externalRoundId },
    realAmount,
  });
}

export async function settleBonusRound(
  deps: WageringDeps,
  tx: DrizzleTx,
  args: BonusSettleArgs,
): Promise<BonusSettleOutcome> {
  return withAdvisoryXactLock(tx, bonusLocks.roundSettle(args), async () => {
    const outcome = await settleLockedRound(deps, tx, args);
    if (args.final) {
      await closeWagerTracking(deps, tx, args);
    }
    return outcome;
  });
}

export async function closeBonusRound(
  deps: WageringDeps,
  tx: DrizzleTx,
  args: BonusCloseRoundArgs,
): Promise<{ completed: BonusCompletion[] }> {
  return withAdvisoryXactLock(tx, bonusLocks.roundSettle(args), async () => {
    const grantIds = await settleGrantRounds(tx, args);
    await closeWagerTracking(deps, tx, args);
    return { completed: await resolveGrants(deps, tx, grantIds, args.realBalance) };
  });
}

async function settleLockedRound(
  deps: WageringDeps,
  tx: DrizzleTx,
  args: BonusSettleArgs,
): Promise<BonusSettleOutcome> {
  const lockedGrantIds = await lockRoundGrants(tx, args);
  const stakes = await readRoundStakes(tx, args);
  const reversal = args.kind === 'bet_reversal';

  if (stakes.length === 0) {
    await trackReturn(deps, tx, args, args.amount);
    return { bonusShare: MONEY_ZERO, realShare: args.amount, completed: [] };
  }

  const outstanding = stakes.map((stake) => outstandingOf(stake));
  const totalStake = outstanding.reduce(
    (sum, row) => moneyAdd(sum, moneyAdd(row.bonus, row.realTotal)),
    MONEY_ZERO,
  );

  if (!moneyIsPositive(totalStake)) {
    await settleGrantRounds(tx, args, lockedGrantIds);
    return { bonusShare: MONEY_ZERO, realShare: MONEY_ZERO, completed: [] };
  }

  const applyAmount =
    reversal && moneyCompare(args.amount, totalStake) > 0 ? totalStake : args.amount;
  const slices = sliceOutstanding(outstanding, applyAmount);
  const realReturned = slices.reduce((sum, { slice }) => moneyAdd(sum, realOf(slice)), MONEY_ZERO);
  await trackReturn(deps, tx, args, realReturned);
  const { settled, forfeited } = await applySlices(tx, args, slices);

  const realShareOut = moneySubtract(moneySubtract(applyAmount, settled), forfeited);
  const realShare = moneyIsPositive(realShareOut) ? realShareOut : MONEY_ZERO;

  if (!args.final && !(reversal && moneyCompare(applyAmount, totalStake) >= 0)) {
    return { bonusShare: settled, realShare, completed: [] };
  }
  const grantIds = await settleGrantRounds(tx, args, lockedGrantIds);
  const completed = await resolveGrants(deps, tx, grantIds, moneyAdd(args.realBalance, realShare));
  return { bonusShare: settled, realShare, completed };
}

function trackReturn(deps: WageringDeps, tx: DrizzleTx, args: BonusSettleArgs, amount: string) {
  return args.kind === 'bet_reversal'
    ? reverseWagerTracking(deps, tx, args, amount)
    : recordWinTracking(deps, tx, args, amount);
}

function realOf(slice: FundSplit) {
  return moneyAdd(slice.free, moneyAdd(slice.unlinked, slice.linked));
}

function sliceOutstanding(outstanding: Outstanding[], applyAmount: string) {
  const count = outstanding.length;
  const pots = [
    ...outstanding.map((row) => row.bonus),
    ...outstanding.map((row) => row.linked),
    ...outstanding.map((row) => row.unlinked),
    ...outstanding.map((row) => row.free),
  ];
  const shares = splitAcross(applyAmount, pots) ?? pots.map(() => MONEY_ZERO);
  const share = (i: number) => shares[i] ?? MONEY_ZERO;
  return outstanding.map((row, i) => ({
    row,
    slice: {
      bonus: share(i),
      linked: share(count + i),
      unlinked: share(2 * count + i),
      free: share(3 * count + i),
    },
  }));
}

async function applySlices(
  tx: DrizzleTx,
  args: BonusSettleArgs,
  slices: ReturnType<typeof sliceOutstanding>,
) {
  return foldAsync(slices, {
    seed: { settled: MONEY_ZERO, forfeited: MONEY_ZERO },
    step: async (totals, slice) => {
      const applied = await applySlice(tx, args, slice);
      return {
        settled: moneyAdd(totals.settled, applied.settled),
        forfeited: moneyAdd(totals.forfeited, applied.forfeited),
      };
    },
  });
}

async function applySlice(
  tx: DrizzleTx,
  args: BonusSettleArgs,
  { row, slice }: ReturnType<typeof sliceOutstanding>[number],
) {
  const nothing = { settled: MONEY_ZERO, forfeited: MONEY_ZERO };
  const reversal = args.kind === 'bet_reversal';
  const realSlice = realOf(slice);
  if (!moneyIsPositive(slice.bonus) && !moneyIsPositive(realSlice)) {
    return nothing;
  }

  const applied = reversal
    ? await reverseGrantRound(tx, args, { outstanding: row, slice })
    : await creditGrantBonus(tx, row.stake.grantId, slice);
  if (applied === null) {
    const lost = { grantId: row.stake.grantId, bonus: slice.bonus };
    return (await recordForfeitedSlice(tx, args, lost))
      ? { ...nothing, forfeited: slice.bonus }
      : nothing;
  }

  await tx.insert(promoGrantEntry).values({
    grantId: row.stake.grantId,
    userId: args.userId,
    currency: args.currency,
    type: reversal ? 'reversal' : 'win',
    bonusAmount: slice.bonus,
    realAmount: realSlice,
    unlinkedAmount: slice.unlinked,
    linkedAmount: slice.linked,
    wageringDelta: reversal ? `-${applied.progressReversed}` : MONEY_ZERO,
    balanceAfter: applied.balanceAfter,
    providerName: args.providerName,
    externalRoundId: args.externalRoundId,
  });
  return { ...nothing, settled: slice.bonus };
}

async function recordForfeitedSlice(
  tx: DrizzleTx,
  args: BonusSettleArgs,
  { grantId, bonus }: { grantId: PromoGrant['id']; bonus: string },
): Promise<boolean> {
  const status = await readGrantStatus(tx, grantId);
  if (status === 'completed' || !moneyIsPositive(bonus)) {
    return false;
  }
  await tx.insert(promoGrantEntry).values({
    grantId,
    userId: args.userId,
    currency: args.currency,
    type: 'forfeit',
    bonusAmount: MONEY_ZERO,
    realAmount: bonus,
    balanceAfter: await readGrantBalance(tx, grantId),
    providerName: args.providerName,
    externalRoundId: args.externalRoundId,
  });
  return true;
}
