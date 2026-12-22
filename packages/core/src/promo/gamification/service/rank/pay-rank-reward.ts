import { and, eq } from 'drizzle-orm';
import type { DrizzleTx } from '@openora/core/server';
import { RANK_PERIODIC_REWARD_PROVIDER_NAME } from '../../contract/index.js';
import { type PromoRankPeriodicReward, promoRankPeriodicReward } from '../../schema/index.js';
import { announceCashCredit } from '../shared/announce-cash-credit.js';
import type { RankRewardClaimDeps, PaidOutcome, Claimed } from './rank.types.js';
import { RankRewardAlreadyClaimedError } from './rank.errors.js';

async function auditRankRewardPaid(
  deps: RankRewardClaimDeps,
  tx: DrizzleTx,
  row: PromoRankPeriodicReward,
  { outcome, transactionId }: Pick<Claimed, 'outcome' | 'transactionId'>,
) {
  const claimed = outcome === 'claimed';
  await deps.audit.recordInTransaction(tx, {
    actorId: claimed
      ? ((await deps.identity.getPlayerIdByUserId(row.userId, tx)) ?? row.userId)
      : null,
    actorType: claimed ? 'player' : 'system',
    action: claimed ? 'promo.rank_reward.claimed' : 'promo.rank_reward.auto_paid',
    resourceType: 'promo_rank_periodic_reward',
    resourceId: row.id,
    before: { status: 'claimable' },
    after: {
      status: outcome,
      userId: row.userId,
      kind: row.kind,
      periodKey: row.periodKey,
      currency: row.currency,
      amount: row.amount,
      transactionId,
    },
  });
}

export async function payRankReward(
  deps: RankRewardClaimDeps,
  tx: DrizzleTx,
  row: PromoRankPeriodicReward,
  { idempotencyKey, outcome }: { idempotencyKey: string | null; outcome: PaidOutcome },
): Promise<Claimed> {
  const wallet = deps.wallet;
  if (!wallet) {
    throw new Error('rank reward claim needs WALLET_COMMANDS bound');
  }
  const credited = await wallet.credit(tx, {
    userId: row.userId,
    amount: row.amount,
    currency: row.currency,
    type: 'cashback',
    allowNewWallet: true,
    allowNewCurrency: true,
    providerRef: {
      providerName: RANK_PERIODIC_REWARD_PROVIDER_NAME,
      providerRefId: row.id,
      responseSnapshot: { rewardId: row.id },
    },
  });
  if (!credited.ok || !credited.moved) {
    throw new Error(
      `rank reward credit failed: ${credited.ok ? 'already credited' : credited.reason}`,
    );
  }
  const [flipped] = await tx
    .update(promoRankPeriodicReward)
    .set({
      status: outcome,
      idempotencyKey,
      transactionId: credited.transactionId,
      settledAt: new Date(),
    })
    .where(
      and(eq(promoRankPeriodicReward.id, row.id), eq(promoRankPeriodicReward.status, 'claimable')),
    )
    .returning({ id: promoRankPeriodicReward.id });
  if (!flipped) {
    throw new RankRewardAlreadyClaimedError();
  }
  await auditRankRewardPaid(deps, tx, row, { outcome, transactionId: credited.transactionId });
  await announceCashCredit(tx, deps, {
    userId: row.userId,
    amount: row.amount,
    currency: row.currency,
    transactionId: credited.transactionId,
  });
  const payload: Claimed = {
    userId: row.userId,
    rewardId: row.id,
    kind: row.kind,
    currency: row.currency,
    amount: row.amount,
    transactionId: credited.transactionId,
    outcome,
  };
  await deps.events.emitInTransaction(tx, 'promo.rank.reward.claimed', payload);
  deps.logger.info({ ...payload }, 'rank reward paid');
  return payload;
}
