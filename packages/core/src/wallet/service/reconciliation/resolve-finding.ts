import { eq, and } from 'drizzle-orm';
import type { User, ClientMeta } from '@openora/core/contracts';
import { moneyEquals } from '@openora/core/server';
import type {
  ReconciliationResolution,
  WalletReconciliationFinding as WalletReconciliationFindingDto,
} from '../../contract/index.js';
import {
  type WalletReconciliationFinding as WalletReconciliationFindingRow,
  walletReconciliationFinding,
  walletTransaction,
} from '../../schema/index.js';
import { announceDepositCompleted } from '../deposit/announce-deposit-completed.js';
import { HeldDepositNotFoundError } from '../deposit/deposit.errors.js';
import { releaseHeldDeposit } from '../deposit/release-held-deposit.js';
import { parseLedgerPairKey } from '../ledger-invariant/ledger-pair-key.js';
import type { LedgerPairState } from '../ledger-invariant/lock-and-check-ledger-pair.js';
import { type BaselineMove, rebaselinePair } from '../ledger-invariant/rebaseline-pair.js';
import { sameAddress } from '../reconciliation-checks/reconcile-deposits.js';
import {
  DEPOSIT_FINDING_KINDS,
  lockVendorDeposit,
} from '../reconciliation-finding/insert-finding.js';
import {
  assertOutcomeAllowed,
  type HeldRowType,
  HELD_ROW_SETTLED_BY_CREDIT,
  LEDGER_FINDING_KINDS,
} from './assert-outcome-allowed.js';
import {
  type CreditedDeposit,
  creditDepositFinding,
  recordRgBreachForHandCredit,
} from './credit-deposit-finding.js';
import type { ReconciliationDeps } from './deps.js';
import { toFindingDto } from './list-findings.js';
import {
  ReconciliationFindingNotFoundError,
  ReconciliationOutcomeNotAllowedError,
  ReconciliationCreditTransactionNotFoundError,
  ReconciliationCreditMismatchError,
  ReconciliationRefundAmountError,
} from './reconciliation.errors.js';
import {
  recordRefund,
  markHeldDepositRefunded,
  recordMissingDepositRefunded,
} from './record-refund.js';
import {
  type PlainUncheckedFiling,
  assertLedgerFindingStands,
  plainUncheckedFiling,
  settleCleanLedgerPair,
  backfillDriftOf,
} from './settle-clean-ledger-pair.js';

export async function resolveFinding(
  deps: ReconciliationDeps,
  adminId: User['id'],
  id: WalletReconciliationFindingRow['id'],
  resolution: ReconciliationResolution,
  meta?: ClientMeta,
): Promise<WalletReconciliationFindingDto> {
  const { dto, credited } = await deps.drizzle.db.transaction(async (txn) => {
    const [finding] = await txn
      .select()
      .from(walletReconciliationFinding)
      .where(eq(walletReconciliationFinding.id, id))
      .for('update');
    if (!finding) {
      throw new ReconciliationFindingNotFoundError(id);
    }
    if (finding.status !== 'open') {
      return { dto: toFindingDto(finding), credited: undefined };
    }
    assertOutcomeAllowed(finding.kind, resolution.outcome);
    if (DEPOSIT_FINDING_KINDS.has(finding.kind) && finding.externalId) {
      await lockVendorDeposit(txn, finding.providerName, finding.externalId);
    }

    let transactionId: string | undefined;
    let resolutionNote: string | null = null;
    let settledHeldRow: { id: string; type: HeldRowType } | null = null;
    let refundedDepositId: string | null = null;
    let creditedDeposit: CreditedDeposit | undefined;
    let releasedDeposit: CreditedDeposit | undefined;
    let baseline: BaselineMove | null = null;
    let cleanCheck: LedgerPairState | undefined;
    let filedDrift: string | undefined;
    let plainFiling: PlainUncheckedFiling | undefined;

    if (resolution.outcome === 'credited') {
      if (DEPOSIT_FINDING_KINDS.has(finding.kind)) {
        if (resolution.transactionId) {
          throw new ReconciliationOutcomeNotAllowedError(
            finding.kind,
            'credited',
            'deposit_credit_names_a_transaction',
          );
        }
        creditedDeposit = await creditDepositFinding(
          deps,
          txn,
          finding,
          adminId,
          resolution.userId,
        );
        transactionId = creditedDeposit.transactionId;
      } else {
        if (!resolution.transactionId) {
          throw new ReconciliationOutcomeNotAllowedError(
            finding.kind,
            'credited',
            'credit_names_no_transaction',
          );
        }
        const [tx] = await txn
          .select()
          .from(walletTransaction)
          .where(eq(walletTransaction.id, resolution.transactionId))
          .for('update');
        if (!tx) {
          throw new ReconciliationCreditTransactionNotFoundError(resolution.transactionId);
        }
        if (
          tx.type !== 'manual_credit' ||
          finding.currency === null ||
          tx.currency.toUpperCase() !== finding.currency.toUpperCase() ||
          finding.amount === null ||
          !moneyEquals(tx.amount, finding.amount)
        ) {
          throw new ReconciliationCreditMismatchError();
        }
        if (tx.status !== 'completed') {
          throw new ReconciliationOutcomeNotAllowedError(
            finding.kind,
            'credited',
            'credit_not_completed',
          );
        }
        const [claimed] = await txn
          .select({ id: walletReconciliationFinding.id })
          .from(walletReconciliationFinding)
          .where(eq(walletReconciliationFinding.transactionId, tx.id))
          .limit(1);
        if (claimed) {
          throw new ReconciliationOutcomeNotAllowedError(
            finding.kind,
            'credited',
            'credit_already_used',
          );
        }
        transactionId = tx.id;
        const held = HELD_ROW_SETTLED_BY_CREDIT[finding.kind];
        if (held) {
          const [heldRow] = finding.transactionId
            ? await txn
                .select()
                .from(walletTransaction)
                .where(eq(walletTransaction.id, finding.transactionId))
                .for('update')
            : [];
          if (heldRow?.type !== held.type || heldRow.status !== 'processing') {
            throw new ReconciliationOutcomeNotAllowedError(finding.kind, 'credited', held.refusal);
          }
          if (tx.walletId !== heldRow.walletId) {
            throw new ReconciliationCreditMismatchError();
          }
          await txn
            .update(walletTransaction)
            .set({ reversedTransactionId: heldRow.id })
            .where(eq(walletTransaction.id, tx.id));
          settledHeldRow = { id: heldRow.id, type: held.type };
        }
      }
    } else if (resolution.outcome === 'released') {
      if (!finding.transactionId) {
        throw new HeldDepositNotFoundError();
      }
      const deposit = await releaseHeldDeposit(deps.wallet, txn, finding.transactionId, adminId);
      releasedDeposit = { ...deposit, transactionId: finding.transactionId };
    } else if (resolution.outcome === 'refunded') {
      if (finding.amount === null || !moneyEquals(resolution.amount, finding.amount)) {
        throw new ReconciliationRefundAmountError(resolution.amount, finding.amount);
      }
      if (
        finding.sourceAddress !== null &&
        !sameAddress(finding.sourceAddress, resolution.destinationAddress) &&
        !resolution.note
      ) {
        throw new ReconciliationOutcomeNotAllowedError(
          finding.kind,
          'refunded',
          'refund_destination_without_note',
        );
      }
      await recordRefund(txn, finding);
      resolutionNote = [
        `refunded ${resolution.amount} ${finding.currency ?? ''} on chain in ${resolution.txHash} to ${resolution.destinationAddress}`,
        resolution.note,
      ]
        .filter(Boolean)
        .join(': ');
      if (finding.kind === 'held_deposit') {
        refundedDepositId = await markHeldDepositRefunded(txn, finding.transactionId, adminId);
      } else if (finding.kind === 'missing_deposit' || finding.kind === 'below_minimum_deposit') {
        refundedDepositId = await recordMissingDepositRefunded(deps, txn, finding, adminId);
      }
    } else if (resolution.outcome === 'rebaselined') {
      const pair = parseLedgerPairKey(finding.externalId);
      if (!pair) {
        throw new ReconciliationOutcomeNotAllowedError(
          finding.kind,
          'rebaselined',
          'not_a_ledger_pair',
        );
      }
      await assertLedgerFindingStands(txn, finding, pair);
      plainFiling = await plainUncheckedFiling(txn, finding, pair);
      baseline = await rebaselinePair(txn, pair.walletId, pair.currency, finding.id);
      if (!baseline) {
        throw new ReconciliationOutcomeNotAllowedError(
          finding.kind,
          'rebaselined',
          'unpriced_rows_after_cut',
        );
      }
      resolutionNote = resolution.note;
    } else {
      if (LEDGER_FINDING_KINDS.has(finding.kind)) {
        ({ check: cleanCheck, baseline } = await settleCleanLedgerPair(txn, finding));
        filedDrift = backfillDriftOf(finding);
      }
      resolutionNote = resolution.note;
    }

    const [row] = await txn
      .update(walletReconciliationFinding)
      .set({
        status: 'resolved',
        resolvedBy: adminId,
        resolvedAt: new Date(),
        resolutionNote,
        ...(transactionId ? { transactionId } : {}),
      })
      .where(eq(walletReconciliationFinding.id, id))
      .returning();
    if (!row) {
      throw new ReconciliationFindingNotFoundError(id);
    }

    if (settledHeldRow) {
      await txn
        .update(walletTransaction)
        .set({ status: 'failed' })
        .where(
          and(
            eq(walletTransaction.id, settledHeldRow.id),
            eq(walletTransaction.type, settledHeldRow.type),
            eq(walletTransaction.status, 'processing'),
          ),
        );
    }
    await deps.audit.recordInTransaction(txn, {
      actorId: adminId,
      actorType: 'admin',
      action: 'wallet.reconciliation_finding.resolved',
      resourceType: 'wallet_reconciliation_finding',
      resourceId: row.id,
      before: {
        status: 'open',
        transactionId: finding.transactionId,
        ...(cleanCheck ? { check: cleanCheck } : {}),
        ...(filedDrift ? { filedDrift } : {}),
      },
      after: {
        status: row.status,
        outcome: resolution.outcome,
        transactionId: row.transactionId,
        resolutionNote: row.resolutionNote,
        closedWithdrawalId: settledHeldRow?.type === 'withdrawal' ? settledHeldRow.id : null,
        closedSwapId: settledHeldRow?.type === 'swap_out' ? settledHeldRow.id : null,
        releasedDepositId: releasedDeposit?.transactionId ?? null,
        creditedDeposit: creditedDeposit ?? null,
        refundedDepositId,
        ...(baseline ? { baseline } : {}),
        ...plainFiling,
        ...(resolution.outcome === 'refunded'
          ? {
              refundAmount: resolution.amount,
              refundCurrency: finding.currency,
              refundTxHash: resolution.txHash,
              refundDestinationAddress: resolution.destinationAddress,
              refundDestinationDiffersFromSource:
                finding.sourceAddress === null
                  ? null
                  : !sameAddress(finding.sourceAddress, resolution.destinationAddress),
            }
          : {}),
      },
      ...meta,
    });
    const announced = creditedDeposit ?? releasedDeposit;
    if (announced) {
      await announceDepositCompleted(deps.wallet, txn, announced);
    }
    return {
      dto: toFindingDto(row),
      credited: creditedDeposit
        ? { finding: row, deposit: creditedDeposit }
        : releasedDeposit
          ? { finding: undefined, deposit: releasedDeposit }
          : undefined,
    };
  });

  if (credited?.finding) {
    await recordRgBreachForHandCredit(deps, credited.finding, credited.deposit);
  }
  return dto;
}
