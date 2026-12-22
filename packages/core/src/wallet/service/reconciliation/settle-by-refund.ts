import { type DrizzleTx, moneyEquals } from '@openora/core/server';
import type { User } from '@openora/core/contracts';
import type { WalletReconciliationFinding as WalletReconciliationFindingRow } from '../../schema/index.js';
import { sameAddress } from '../reconciliation-checks/reconcile-deposits.js';
import type { ReconciliationDeps } from './deps.js';
import {
  ReconciliationOutcomeNotAllowedError,
  ReconciliationRefundAmountError,
} from './reconciliation.errors.js';
import {
  recordRefund,
  markHeldDepositRefunded,
  recordMissingDepositRefunded,
} from './record-refund.js';
import type { OpenFinding, ResolutionOf, Settlement } from './settlement.js';

export async function settleByRefund(
  deps: ReconciliationDeps,
  txn: DrizzleTx,
  { finding, adminId }: OpenFinding,
  resolution: ResolutionOf<'refunded'>,
): Promise<Settlement> {
  assertRefundMatches(finding, resolution);
  await recordRefund(txn, finding);
  const resolutionNote = [
    `refunded ${resolution.amount} ${finding.currency ?? ''} on chain in ${resolution.txHash} to ${resolution.destinationAddress}`,
    resolution.note,
  ]
    .filter(Boolean)
    .join(': ');
  return {
    resolutionNote,
    refundedDepositId: await refundedDeposit(deps, txn, { finding, adminId }),
  };
}

function assertRefundMatches(
  finding: WalletReconciliationFindingRow,
  resolution: ResolutionOf<'refunded'>,
): void {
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
}

async function refundedDeposit(
  deps: ReconciliationDeps,
  txn: DrizzleTx,
  { finding, adminId }: { finding: WalletReconciliationFindingRow; adminId: User['id'] },
) {
  if (finding.kind === 'held_deposit') {
    return markHeldDepositRefunded(txn, finding.transactionId, adminId);
  }
  if (finding.kind === 'missing_deposit' || finding.kind === 'below_minimum_deposit') {
    return recordMissingDepositRefunded(deps, txn, finding, adminId);
  }
  return null;
}
