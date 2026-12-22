import type {
  BonusSettleArgs,
  BonusSettleOutcome,
  BonusCloseRoundArgs,
  BonusCompletion,
} from '@openora/core/contracts';
import {
  type DrizzleTx,
  withAdvisoryXactLock,
  MONEY_ZERO,
  moneyAdd,
  moneyCompare,
  moneySubtract,
} from '@openora/core/server';
import { promoGrantEntry } from '../../schema/index.js';
import { splitAcross } from '../shared/fund-bucket.js';
import type { WageringDeps } from '../shared/deps.js';
import { roundLockKey, readRoundStakes, outstandingOf } from './read-round-stakes.js';
import {
  closeWagerTracking,
  reverseWagerTracking,
  recordWinTracking,
} from './record-win-tracking.js';
import { resolveGrants } from './resolve-grants.js';
import {
  reverseGrantRound,
  creditGrantBonus,
  readGrantStatus,
  readGrantBalance,
} from './reverse-grant-round.js';
import { settleGrantRounds, lockRoundGrants } from './settle-grant-rounds.js';
import { isPositive } from './split-across-grants.js';

export async function settleBonusRound(
  deps: WageringDeps,
  tx: DrizzleTx,
  args: BonusSettleArgs,
): Promise<BonusSettleOutcome> {
  return withAdvisoryXactLock(tx, roundLockKey(args), async () => {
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
  return withAdvisoryXactLock(tx, roundLockKey(args), async () => {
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
  const stakes = await readRoundStakes(
    tx,
    args.userId,
    args.currency,
    args.providerName,
    args.externalRoundId,
  );
  const reversal = args.kind === 'bet_reversal';

  if (stakes.length === 0) {
    await (reversal
      ? reverseWagerTracking(deps, tx, args, args.amount)
      : recordWinTracking(deps, tx, args, args.amount));
    return { bonusShare: MONEY_ZERO, realShare: args.amount, completed: [] };
  }

  const outstanding = stakes.map((stake) => outstandingOf(stake));
  const totalStake = outstanding.reduce(
    (sum, row) => moneyAdd(sum, moneyAdd(row.bonus, row.realTotal)),
    MONEY_ZERO,
  );

  if (!isPositive(totalStake)) {
    await settleGrantRounds(tx, args, lockedGrantIds);
    return { bonusShare: MONEY_ZERO, realShare: MONEY_ZERO, completed: [] };
  }

  const applyAmount =
    reversal && moneyCompare(args.amount, totalStake) > 0 ? totalStake : args.amount;
  const count = outstanding.length;
  const pots = [
    ...outstanding.map((row) => row.bonus),
    ...outstanding.map((row) => row.linked),
    ...outstanding.map((row) => row.unlinked),
    ...outstanding.map((row) => row.free),
  ];
  const shares = splitAcross(applyAmount, pots) ?? pots.map(() => MONEY_ZERO);
  const share = (i: number) => shares[i] ?? MONEY_ZERO;
  const slices = outstanding.map((row, i) => ({
    row,
    slice: {
      bonus: share(i),
      linked: share(count + i),
      unlinked: share(2 * count + i),
      free: share(3 * count + i),
    },
  }));
  const realReturned = slices.reduce(
    (sum, { slice }) => moneyAdd(sum, moneyAdd(slice.free, moneyAdd(slice.unlinked, slice.linked))),
    MONEY_ZERO,
  );
  await (reversal
    ? reverseWagerTracking(deps, tx, args, realReturned)
    : recordWinTracking(deps, tx, args, realReturned));

  let settled = MONEY_ZERO;
  let forfeited = MONEY_ZERO;
  for (const { row, slice } of slices) {
    const realSlice = moneyAdd(slice.free, moneyAdd(slice.unlinked, slice.linked));
    if (!isPositive(slice.bonus) && !isPositive(realSlice)) {
      continue;
    }

    const applied = reversal
      ? await reverseGrantRound(tx, args, { outstanding: row, slice })
      : await creditGrantBonus(tx, row.stake.grantId, slice);
    if (applied === null) {
      const status = await readGrantStatus(tx, row.stake.grantId);
      if (status !== 'completed' && isPositive(slice.bonus)) {
        forfeited = moneyAdd(forfeited, slice.bonus);
        await tx.insert(promoGrantEntry).values({
          grantId: row.stake.grantId,
          userId: args.userId,
          currency: args.currency,
          type: 'forfeit',
          bonusAmount: MONEY_ZERO,
          realAmount: slice.bonus,
          balanceAfter: await readGrantBalance(tx, row.stake.grantId),
          providerName: args.providerName,
          externalRoundId: args.externalRoundId,
        });
      }
      continue;
    }
    settled = moneyAdd(settled, slice.bonus);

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
  }

  const realShareOut = moneySubtract(moneySubtract(applyAmount, settled), forfeited);
  const realShare = isPositive(realShareOut) ? realShareOut : MONEY_ZERO;

  if (!args.final && !(reversal && moneyCompare(applyAmount, totalStake) >= 0)) {
    return { bonusShare: settled, realShare, completed: [] };
  }
  const grantIds = await settleGrantRounds(tx, args, lockedGrantIds);
  const completed = await resolveGrants(deps, tx, grantIds, moneyAdd(args.realBalance, realShare));
  return { bonusShare: settled, realShare, completed };
}
