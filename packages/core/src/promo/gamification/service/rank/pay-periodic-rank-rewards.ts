import { cashClaimBlocker } from '../shared/cash-claim-blocker.js';
import { type RankPeriodKind } from './rank-period-kinds.js';
import { lastCompletePeriod } from './last-complete-period.js';
import type { RankPayoutDeps } from '../shared/deps.js';
import { announceGranted } from './announce-granted.js';
import { BATCH } from './batch.js';
import { findPlayersOwed } from './find-players-owed.js';
import { grantRankReward } from './grant-rank-reward.js';
import { isClaimMode } from './is-claim-mode.js';
import { isPayoutBlocked } from './is-payout-blocked.js';
import { leaveRewardClaimable } from './leave-reward-claimable.js';
import { markPeriodPaid } from './mark-period-paid.js';
import { PERIOD_BONUS } from './period-bonus.js';
import { periodicBonus } from './periodic-bonus.js';
import { pinPeriodTerms } from './pin-period-terms.js';
import { GrantRefusedError } from './rank.errors.js';
import type { Granted, Claimable } from './rank.types.js';
import { readRewardSettings } from './read-reward-settings.js';

export async function payPeriodicRankRewards(
  deps: RankPayoutDeps,
  kind: RankPeriodKind,
  now: Date,
): Promise<(Granted | Claimable)[]> {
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
  const granted: (Granted | Claimable)[] = [];
  let retryRequired = false;
  let after = '00000000-0000-0000-0000-000000000000';

  for (;;) {
    const due = await findPlayersOwed(deps, kind, period, bonus, after, {
      requiresActivity,
      minimumWager,
    });

    for (const player of due) {
      const amount =
        deps.periodicBasis === 'flat'
          ? player.amount
          : periodicBonus({
              margin: player.margin ?? '0',
              edgePercent: player.percent,
              netLoss: player.netLoss ?? '0',
              netLossPercent: player.netLossPercent,
              cap: player.amount,
            });
      if (amount === null || (!claimMode && (await isPayoutBlocked(deps, player.userId)))) {
        continue;
      }
      const owed = { userId: player.userId, currency: player.currency, amount };
      try {
        const paid = await deps.drizzle.db.transaction(async (tx) => {
          if (claimMode) {
            const blocker = await cashClaimBlocker(tx, deps.eligibility, player.userId, {
              lock: true,
            });
            if (blocker) {
              deps.logger.info(
                { kind, sourceRef: period.sourceRef, userId: player.userId, blocker },
                'rank periodic reward skipped - the player cannot claim cash',
              );
              return null;
            }
            return leaveRewardClaimable(
              deps,
              tx,
              owed,
              { kind, period, tierId: player.tierId },
              payout,
            );
          }
          const grant = await grantRankReward(deps, tx, owed, period.sourceRef, terms, payout);
          return announceGranted(deps, tx, grant && { ...grant, rankBonusKind: kind });
        });
        if (paid) {
          granted.push(paid);
        }
      } catch (err) {
        const settled = err instanceof GrantRefusedError || isGrantConflict(err);
        deps.logger.error(
          { err, userId: player.userId, sourceRef: period.sourceRef, settled },
          'rank periodic payout failed',
        );
        retryRequired ||= !settled;
      }
    }

    const last = due.at(-1);
    if (!last || due.length < BATCH) {
      if (retryRequired) {
        return granted;
      }
      await markPeriodPaid(deps, kind, period.end);
      return granted;
    }
    after = last.userId;
  }
}

const isGrantConflict = (err: unknown) => err instanceof Error && err.name === 'GrantConflictError';
