import { eq } from 'drizzle-orm';
import {
  type User,
  type WalletRail,
  type AutoWithdrawalConfig,
  PaymentRejectedError,
} from '@openora/core/contracts';
import { withAdvisoryXactLock } from '@openora/core/server';
import type { TransactionResult } from '../../contract/index.js';
import { type WalletTransaction, type Wallet, walletTransaction } from '../../schema/index.js';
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
import type { AutoApprovalDecision } from './auto-approval.types.js';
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

    const decided = await claimForAutoApproval(deps, args, {
      cfg,
      pivotAmount: gates.pivotAmount,
    });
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

    await recordAutoApproval(deps, args, {
      ...gates,
      dailyCapAmount: cfg.dailyCapAmount ?? null,
      dailyCapCount: cfg.dailyCapCount ?? null,
      cumulativeAmountUsed: decided.caps.amountUsed,
      cumulativeCountUsed: decided.caps.countUsed,
    });

    return await settleAutoApproved(deps, args, decided);
  } catch (err) {
    walletLogger.error(
      { err, transactionId: args.transactionId },
      'auto-withdrawal evaluation failed',
    );
    return undefined;
  }
}

function claimForAutoApproval(
  deps: WalletDeps,
  args: AutoApprovalRequest,
  { cfg, pivotAmount }: { cfg: AutoWithdrawalConfig; pivotAmount: string },
) {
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
      return { tx: flipped, queued, caps };
    }),
  );
}

async function recordAutoApproval(
  deps: Pick<WalletDeps, 'audit' | 'identityReader' | 'drizzle'>,
  args: AutoApprovalRequest,
  decision: AutoApprovalDecision,
): Promise<void> {
  try {
    await deps.audit.record({
      actorType: 'system',
      action: 'wallet.withdrawal.auto_approved',
      ...withdrawalAuditSubject(
        await deps.identityReader.getPlayerIdByUserIdSafe(args.userId),
        args.transactionId,
      ),
      after: {
        userId: args.userId,
        transactionId: args.transactionId,
        amount: args.amount,
        currency: args.currency,
        reviewRequired: args.reviewRequired ?? null,
        ...decision,
      },
    });
  } catch (err) {
    await deps.drizzle.db
      .update(walletTransaction)
      .set({
        status: 'pending',
        reviewedBy: null,
        reviewedAt: null,
        reviewReason: null,
        autoApprovalPivotAmount: null,
      })
      .where(eq(walletTransaction.id, args.transactionId));
    throw err;
  }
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
