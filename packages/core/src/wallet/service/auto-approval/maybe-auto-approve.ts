import {
  type User,
  type Player,
  type WalletRail,
  type AutoWithdrawalConfig,
  PaymentRejectedError,
} from '@openora/core/contracts';
import { type DrizzleTx, withAdvisoryXactLock } from '@openora/core/server';
import type { TransactionResult } from '../../contract/index.js';
import type { WalletTransaction, Wallet } from '../../schema/index.js';
import { type WalletDeps, walletLogger } from '../shared/deps.js';
import {
  flipToProcessing,
  revertFlipIfBlocked,
} from '../withdrawal-approval/flip-to-processing.js';
import { settleApproved } from '../withdrawal-approval/settle-approved.js';
import { isWithdrawalHeldLocked } from '../withdrawal/is-withdrawal-held.js';
import { withdrawalAuditSubject } from '../withdrawal/withdrawal-audit-subject.js';
import { WithdrawalHeldError } from '../withdrawal/withdrawal.errors.js';
import { autoApprovalCaps, AUTO_APPROVED_REASON } from './auto-approval-caps.js';
import type { AutoApprovalDecision, AutoApprovalGates } from './auto-approval.types.js';
import { evaluateAutoApproval } from './evaluate-auto-approval.js';

type AutoApprovalRequest = {
  userId: User['id'];
  amount: string;
  currency: string;
  transactionId: WalletTransaction['id'];
  walletId: Wallet['id'];
  rail: WalletRail;
  reviewRequired: boolean | undefined;
};

export async function maybeAutoApprove(
  deps: WalletDeps,
  args: AutoApprovalRequest,
): Promise<TransactionResult | undefined> {
  if (!deps.platformConfig?.autoWithdrawal?.enabled) {
    return undefined;
  }

  try {
    const cfg = deps.platformConfig.autoWithdrawal;

    const gates = await evaluateAutoApproval(deps, args);
    if (!gates) {
      return undefined;
    }

    const decided = await claimForAutoApproval(deps, args, { cfg, gates });
    if (!decided) {
      return undefined;
    }
    const blocked = await revertFlipIfBlocked(deps, args.userId, decided.queued);
    if (blocked) {
      walletLogger.info(
        { userId: args.userId, walletId: args.walletId, gate: blocked.reason },
        'auto-withdrawal skipped',
      );
      return undefined;
    }

    return await settleAutoApproved(deps, args, decided);
  } catch (err) {
    walletLogger.error(
      { err, transactionId: args.transactionId },
      'auto-withdrawal evaluation failed',
    );
    return undefined;
  }
}

async function claimForAutoApproval(
  deps: WalletDeps,
  args: AutoApprovalRequest,
  { cfg, gates }: { cfg: AutoWithdrawalConfig; gates: AutoApprovalGates },
) {
  const { pivotAmount } = gates;
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(args.userId);
  return deps.drizzle.db.transaction((txn) =>
    withAdvisoryXactLock(txn, args.userId, async () => {
      const caps = await autoApprovalCaps({ walletId: args.walletId, pivotAmount, cfg }, txn);
      if (caps.exceeded) {
        walletLogger.info(
          { userId: args.userId, walletId: args.walletId, gate: 'daily_cap' },
          'auto-withdrawal skipped',
        );
        return null;
      }
      if (await isWithdrawalHeldLocked(deps, txn, args.userId)) {
        walletLogger.info(
          { userId: args.userId, walletId: args.walletId, gate: 'withdrawal_hold' },
          'auto-withdrawal skipped',
        );
        return null;
      }
      const { queued, flipped } = await flipToProcessing({
        txn,
        withdrawalId: args.transactionId,
        adminId: null,
        from: ['pending'],
        reviewReason: AUTO_APPROVED_REASON,
        autoApprovalPivotAmount: pivotAmount,
      });
      await recordAutoApproval(deps, txn, {
        ...args,
        playerId,
        decision: {
          ...gates,
          dailyCapAmount: cfg.dailyCapAmount ?? null,
          dailyCapCount: cfg.dailyCapCount ?? null,
          cumulativeAmountUsed: caps.amountUsed,
          cumulativeCountUsed: caps.countUsed,
        },
      });
      return { tx: flipped, queued };
    }),
  );
}

function recordAutoApproval(
  deps: Pick<WalletDeps, 'audit'>,
  txn: DrizzleTx,
  {
    playerId,
    decision,
    ...args
  }: AutoApprovalRequest & { playerId: Player['id'] | null; decision: AutoApprovalDecision },
): Promise<void> {
  return deps.audit.recordInTransaction(txn, {
    actorType: 'system',
    action: 'wallet.withdrawal.auto_approved',
    ...withdrawalAuditSubject(playerId, args.transactionId),
    after: {
      userId: args.userId,
      transactionId: args.transactionId,
      amount: args.amount,
      currency: args.currency,
      reviewRequired: args.reviewRequired ?? null,
      ...decision,
    },
  });
}

async function settleAutoApproved(
  deps: WalletDeps,
  args: AutoApprovalRequest,
  { tx, queued }: { tx: WalletTransaction; queued: WalletTransaction },
): Promise<TransactionResult | undefined> {
  try {
    return await settleApproved(deps, tx, queued, null);
  } catch (err) {
    if (err instanceof PaymentRejectedError) {
      return { transactionId: args.transactionId, status: 'failed' };
    }
    if (err instanceof WithdrawalHeldError) {
      walletLogger.info(
        { userId: args.userId, walletId: args.walletId, gate: 'withdrawal_hold' },
        'auto-withdrawal skipped',
      );
      return undefined;
    }
    throw err;
  }
}
