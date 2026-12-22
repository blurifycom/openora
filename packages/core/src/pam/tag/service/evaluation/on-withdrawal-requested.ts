import z from 'zod';
import {
  queue,
  domainEventSchemas,
  WithdrawalScreeningInputSchema,
  type DomainEventPayload,
  type WithdrawalScreeningInput,
  WithdrawalScreeningResultSchema,
  type User,
  normalizeKycStatus,
} from '@openora/core/contracts';
import {
  SYSTEM_ACTOR_ID,
  type HighRiskAmountBreachDetail,
  type HighRiskCountBreachDetail,
} from '@openora/core/pam/contracts/tag';
import { moneyToNumber } from '@openora/core/server';
import {
  assignWithdrawalReview,
  recordWithdrawalVerdict,
} from '../assignment/assign-player-tag.js';
import type { TagEvaluationDeps } from './tag-evaluation-deps.js';
import { getEnabledRule, tagEvaluationLogger, tryAssignTag } from './try-assign-tag.js';

export const WITHDRAWAL_SCREENING_QUEUE = queue('tag.withdrawal-screening');

const WITHDRAWAL_SCREENING_RETRY = {
  attempts: 5,
  backoff: { type: 'exponential', delayMs: 15_000 },
} as const;

export const WithdrawalScreeningJobSchema = domainEventSchemas['wallet.withdrawal.requested']
  .pick({ userId: true, transactionId: true })
  .extend({
    amountReviewRequired: z.boolean(),
    input: WithdrawalScreeningInputSchema.nullable(),
  });

export type WithdrawalScreeningJob = z.infer<typeof WithdrawalScreeningJobSchema>;

export function withdrawalScreeningInput(
  event: DomainEventPayload<'wallet.withdrawal.requested'>,
): WithdrawalScreeningInput | null {
  if (!event.rail) {
    return null;
  }
  return {
    userId: event.userId,
    playerId: event.playerId,
    transactionId: event.transactionId,
    amount: event.amount,
    currency: event.currency,
    rail: event.rail,
    network: event.network ?? null,
    destinationAddress: event.destinationAddress ?? null,
    destinationTag: event.destinationTag ?? null,
  };
}

async function isWithdrawalReviewThresholdCrossed(
  deps: TagEvaluationDeps,
  amount: string,
): Promise<boolean> {
  const rule = await getEnabledRule(deps, 'withdrawal_review');
  if (!rule || rule.threshold === null) {
    return false;
  }
  return moneyToNumber(amount) >= moneyToNumber(rule.threshold);
}

export async function onWithdrawalRequested(deps: TagEvaluationDeps, payload: unknown) {
  const parsed = domainEventSchemas['wallet.withdrawal.requested'].safeParse(payload);
  if (!parsed.success) {
    tagEvaluationLogger.error(
      { issues: parsed.error.issues },
      'malformed wallet.withdrawal.requested dropped',
    );
    return;
  }
  const { userId, amount, transactionId } = parsed.data;
  const amountReviewRequired = await isWithdrawalReviewThresholdCrossed(deps, amount);
  if (amountReviewRequired) {
    const playerId =
      parsed.data.playerId ?? (await deps.identityReader.getPlayerIdByUserId(userId));
    if (!playerId) {
      tagEvaluationLogger.error(
        { userId, transactionId },
        'withdrawal needs review but has no player; left unscreened',
      );
      return;
    }
    const tagged = await assignWithdrawalReview(deps.tag, {
      playerId,
      tagKey: 'withdrawal_review',
      assignReason: 'single withdrawal attempt exceeded review threshold',
      assignActor: 'scheduled',
      assignActorUserId: SYSTEM_ACTOR_ID,
    });
    if (tagged) {
      await evaluateBasicKycNeededOnDeposit(deps, userId);
    }
  }
  if (!deps.withdrawalScreener) {
    await recordWithdrawalVerdict(deps.tag, {
      userId,
      transactionId,
      reviewRequired: amountReviewRequired,
      screenerReviewRequired: false,
    });
    return;
  }
  const job: WithdrawalScreeningJob = {
    userId,
    transactionId,
    amountReviewRequired,
    input: withdrawalScreeningInput(parsed.data),
  };
  await deps.jobQueue.enqueue(WITHDRAWAL_SCREENING_QUEUE, job, {
    idempotencyKey: `tag-withdrawal-screening:${transactionId}`,
    ...WITHDRAWAL_SCREENING_RETRY,
  });
}

export async function screenRequestedWithdrawal(
  deps: TagEvaluationDeps,
  job: WithdrawalScreeningJob,
) {
  const screenerReviewRequired = await isScreenerReviewRequired(deps, job);
  await recordWithdrawalVerdict(deps.tag, {
    userId: job.userId,
    transactionId: job.transactionId,
    reviewRequired: job.amountReviewRequired || screenerReviewRequired,
    screenerReviewRequired,
  });
}

async function isScreenerReviewRequired(
  deps: TagEvaluationDeps,
  job: WithdrawalScreeningJob,
): Promise<boolean> {
  if (!deps.withdrawalScreener) {
    throw new Error('withdrawal screening job ran in a process with no screener bound');
  }
  if (!job.input) {
    tagEvaluationLogger.warn(
      { transactionId: job.transactionId },
      'withdrawal event carries no rail; held for review without screening',
    );
    return true;
  }
  const result = await deps.withdrawalScreener.screen(job.input);
  return WithdrawalScreeningResultSchema.parse(result).reviewRequired;
}

async function evaluateBasicKycNeededOnDeposit(deps: TagEvaluationDeps, userId: User['id']) {
  const rule = await getEnabledRule(deps, 'basic_kyc_needed');
  if (!rule) {
    return;
  }
  const [summary] = await deps.adminUserDirectory.lookupPlayers([userId]);
  const status = summary?.kycStatus ? normalizeKycStatus(summary.kycStatus) : null;
  if (status === 'not_started' || status === 'rejected') {
    await tryAssignTag(deps, {
      userId,
      tagKey: 'basic_kyc_needed',
      reason: 'no approved KYC on file despite a completed deposit',
    });
  }
}

export async function onWithdrawalCompleted(deps: TagEvaluationDeps, payload: unknown) {
  const parsed = domainEventSchemas['wallet.withdrawal.completed'].safeParse(payload);
  if (!parsed.success) {
    return;
  }
  const { userId, amount } = parsed.data;

  const rule = await getEnabledRule(deps, 'high_risk');
  if (!rule) {
    return;
  }

  const amountBreach: HighRiskAmountBreachDetail | null =
    rule.threshold !== null && moneyToNumber(amount) >= moneyToNumber(rule.threshold)
      ? { amount, threshold: rule.threshold }
      : null;

  let countBreach: HighRiskCountBreachDetail | null = null;
  if (rule.thresholdDays !== null && rule.thresholdCount !== null) {
    const count = await deps.walletReader.getWithdrawalCountInWindow(userId, rule.thresholdDays);
    if (count >= rule.thresholdCount) {
      countBreach = {
        count,
        thresholdCount: rule.thresholdCount,
        thresholdDays: rule.thresholdDays,
      };
    }
  }

  if (amountBreach || countBreach) {
    await tryAssignTag(deps, {
      userId,
      tagKey: 'high_risk',
      reason: 'withdrawal amount or frequency crossed threshold',
      assignMetadata: { amountBreach, countBreach },
    });
  }
}
