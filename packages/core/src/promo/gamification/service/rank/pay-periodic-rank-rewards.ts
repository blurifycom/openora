import { type DrizzleTx, foldAsync, walkPages, withAdvisoryXactLocks } from '@openora/core/server';
import { cashClaimBlocker } from '../shared/cash-claim-blocker.js';
import type { RankPeriodKind } from './rank-period-kinds.js';
import { lastCompletePeriod, type RankPeriod } from './last-complete-period.js';
import type { RankPayoutDeps, Claimable, PayoutSettings } from './rank.types.js';
import { announceGranted } from './announce-granted.js';
import { BATCH, FIRST_USER_ID } from '../shared/batch.js';
import { findPlayersOwed } from './find-players-owed.js';
import { grantRankReward } from './grant-rank-reward.js';
import { isPayoutBlocked } from './is-payout-blocked.js';
import { PERIOD_BONUS } from './period-bonus.js';
import { periodicBonus } from './periodic-bonus.js';
import { GrantRefusedError } from './rank.errors.js';
import { readRewardSettings } from './read-reward-settings.js';
import { sql, and, eq } from 'drizzle-orm';
import {
  promoRankConfig,
  promoRankPeriodPayout,
  promoRankPeriodicReward,
} from '../../schema/index.js';
import type { RankPeriodicRewardTerms } from '../../contract/index.js';
import { periodLockKey } from './period-lock-key.js';
import type { Uuid } from '@openora/core/contracts';
import { convertToPayoutCurrency } from './convert-to-payout-currency.js';
import type { BonusGranted } from '../shared/shared.types.js';

async function leaveRewardClaimable(
  deps: RankPayoutDeps,
  tx: DrizzleTx,
  owed: { userId: Uuid; currency: string; amount: string },
  {
    kind,
    period,
    tierId,
    payout,
  }: { kind: RankPeriodKind; period: RankPeriod; tierId: Uuid; payout: PayoutSettings },
): Promise<Claimable | null> {
  const paid = await convertToPayoutCurrency(deps, tx, owed, payout);
  const [row] = await tx
    .insert(promoRankPeriodicReward)
    .values({
      userId: owed.userId,
      kind,
      periodKey: period.sourceRef,
      periodStart: period.start,
      periodEnd: period.end,
      tierId,
      ladderCurrency: owed.currency,
      ladderAmount: owed.amount,
      currency: paid.currency,
      amount: paid.amount,
    })
    .onConflictDoNothing()
    .returning({ id: promoRankPeriodicReward.id, amount: promoRankPeriodicReward.amount });
  if (!row) {
    return null;
  }
  const claimable: Claimable = {
    userId: owed.userId,
    rewardId: row.id,
    kind,
    periodKey: period.sourceRef,
    currency: paid.currency,
    amount: row.amount,
  };
  await deps.events.emitInTransaction(tx, 'promo.rank.reward.claimable', claimable);
  return claimable;
}

const isClaimMode = (terms: RankPeriodicRewardTerms): terms is { payout: 'claim' } =>
  terms.payout === 'claim';

async function pinPeriodTerms(
  deps: RankPayoutDeps,
  kind: RankPeriodKind,
  period: RankPeriod,
  current: RankPeriodicRewardTerms,
): Promise<RankPeriodicRewardTerms> {
  const db = deps.drizzle.db;
  await db.transaction((tx) =>
    withAdvisoryXactLocks(tx, [periodLockKey(kind, period.sourceRef)], () =>
      tx
        .insert(promoRankPeriodPayout)
        .values({ kind, periodKey: period.sourceRef, terms: current })
        .onConflictDoNothing(),
    ),
  );
  const [pinned] = await db
    .select({ terms: promoRankPeriodPayout.terms })
    .from(promoRankPeriodPayout)
    .where(
      and(
        eq(promoRankPeriodPayout.kind, kind),
        eq(promoRankPeriodPayout.periodKey, period.sourceRef),
      ),
    );
  if (!pinned) {
    throw new Error(`rank periodic payout: no terms pinned for ${period.sourceRef}`);
  }
  if (isClaimMode(pinned.terms) !== isClaimMode(current)) {
    deps.logger.warn(
      { kind, sourceRef: period.sourceRef, pinned: pinned.terms.payout ?? 'bonus' },
      'rank payout mode changed mid-period - the period finishes in the mode it started in',
    );
  }
  return pinned.terms;
}

async function markPeriodPaid(deps: RankPayoutDeps, kind: RankPeriodKind, end: Date) {
  await deps.drizzle.db.update(promoRankConfig).set({
    paidThrough: sql`${promoRankConfig.paidThrough} || ${JSON.stringify({ [kind]: end.toISOString() })}::jsonb`,
  });
}

type OwedPlayer = Awaited<ReturnType<typeof findPlayersOwed>>[number];

type PeriodPayout = Pick<NonNullable<Awaited<ReturnType<typeof readRewardSettings>>>, 'payout'> & {
  kind: RankPeriodKind;
  period: ReturnType<typeof lastCompletePeriod>;
  terms: Awaited<ReturnType<typeof pinPeriodTerms>>;
};

function owedAmount(deps: RankPayoutDeps, player: OwedPlayer) {
  return deps.periodicBasis === 'flat'
    ? player.amount
    : periodicBonus({
        margin: player.margin ?? '0',
        edgePercent: player.percent,
        netLoss: player.netLoss ?? '0',
        netLossPercent: player.netLossPercent,
        cap: player.amount,
      });
}

async function payOwedPlayer(
  deps: RankPayoutDeps,
  tx: DrizzleTx,
  { player, amount }: { player: OwedPlayer; amount: string },
  { kind, period, terms, payout }: PeriodPayout,
) {
  const owed = { userId: player.userId, currency: player.currency, amount };
  if (isClaimMode(terms)) {
    const blocker = await cashClaimBlocker(tx, deps.eligibility, player.userId, { lock: true });
    if (blocker) {
      deps.logger.info(
        { kind, sourceRef: period.sourceRef, userId: player.userId, blocker },
        'rank periodic reward skipped - the player cannot claim cash',
      );
      return null;
    }
    return leaveRewardClaimable(deps, tx, owed, { kind, period, tierId: player.tierId, payout });
  }
  const grant = await grantRankReward(deps, tx, owed, {
    sourceRef: period.sourceRef,
    terms,
    payout,
  });
  return announceGranted(deps, tx, grant && { ...grant, rankBonusKind: kind });
}

export async function payPeriodicRankRewards(
  deps: RankPayoutDeps,
  kind: RankPeriodKind,
  now: Date,
): Promise<(BonusGranted | Claimable)[]> {
  const settings = await readRewardSettings(deps, kind);
  if (!settings) {
    return [];
  }
  const { anchors, paidThrough, payout, requiresActivity, minimumWager } = settings;
  const period = lastCompletePeriod(kind, now, anchors);
  const settled = paidThrough[kind];
  if (settled !== undefined && new Date(settled) >= period.end) {
    return [];
  }
  const terms = await pinPeriodTerms(deps, kind, period, settings.terms);
  const claimMode = isClaimMode(terms);
  if (!claimMode && !deps.grants) {
    deps.logger.warn(
      { kind, sourceRef: period.sourceRef },
      'rank periodic payout skipped - pinned as a bonus with no bonus grants bound',
    );
    return [];
  }
  const bonus = PERIOD_BONUS[kind];
  const pages = walkPages({
    read: (after: string | null) =>
      findPlayersOwed(deps, { kind, period, bonus }, after ?? FIRST_USER_ID, {
        requiresActivity,
        minimumWager,
      }),
    next: (due) => (due.length < BATCH ? null : due.at(-1)?.userId),
  });
  const outcomes = await foldAsync(pages, {
    seed: [] as PayoutOutcome[],
    step: async (paid, due) => [
      ...paid,
      ...(await payPage(deps, due, { kind, period, terms, payout })),
    ],
  });
  if (!outcomes.includes('retry')) {
    await markPeriodPaid(deps, kind, period.end);
  }
  return outcomes.filter((outcome) => outcome !== 'retry' && outcome !== 'skipped');
}

type PayoutOutcome = BonusGranted | Claimable | 'retry' | 'skipped';

function payPage(deps: RankPayoutDeps, due: readonly OwedPlayer[], payout: PeriodPayout) {
  return foldAsync(due, {
    seed: [] as PayoutOutcome[],
    step: async (paid, player) => [...paid, await tryPayPlayer(deps, player, payout)],
  });
}

async function tryPayPlayer(
  deps: RankPayoutDeps,
  player: OwedPlayer,
  payout: PeriodPayout,
): Promise<PayoutOutcome> {
  const amount = owedAmount(deps, player);
  if (
    amount === null ||
    (!isClaimMode(payout.terms) && (await isPayoutBlocked(deps, player.userId)))
  ) {
    return 'skipped';
  }
  try {
    const paid = await deps.drizzle.db.transaction((tx) =>
      payOwedPlayer(deps, tx, { player, amount }, payout),
    );
    return paid ?? 'skipped';
  } catch (err) {
    const settled = err instanceof GrantRefusedError || isGrantConflict(err);
    deps.logger.error(
      { err, userId: player.userId, sourceRef: payout.period.sourceRef, settled },
      'rank periodic payout failed',
    );
    return settled ? 'skipped' : 'retry';
  }
}

const isGrantConflict = (err: unknown) => err instanceof Error && err.name === 'GrantConflictError';
