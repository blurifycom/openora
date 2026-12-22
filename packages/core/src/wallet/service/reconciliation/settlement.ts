import type { User } from '@openora/core/contracts';
import type { ReconciliationResolution } from '../../contract/index.js';
import type { WalletReconciliationFinding as WalletReconciliationFindingRow } from '../../schema/index.js';
import type { LedgerPairState } from '../ledger-invariant/lock-and-check-ledger-pair.js';
import type { BaselineMove } from '../ledger-invariant/rebaseline-pair.js';
import type { HeldRowType } from './assert-outcome-allowed.js';
import type { CreditedDeposit } from './credit-deposit-finding.js';
import type { PlainUncheckedFiling } from './settle-clean-ledger-pair.js';

export type Settlement = {
  transactionId?: string;
  resolutionNote: string | null;
  settledHeldRow?: { id: string; type: HeldRowType };
  refundedDepositId?: string | null;
  creditedDeposit?: CreditedDeposit;
  releasedDeposit?: CreditedDeposit;
  baseline?: BaselineMove | null;
  cleanCheck?: LedgerPairState;
  filedDrift?: string;
  plainFiling?: PlainUncheckedFiling;
};

export type OpenFinding = {
  finding: WalletReconciliationFindingRow;
  adminId: User['id'];
};

export type ResolutionOf<O extends ReconciliationResolution['outcome']> = Extract<
  ReconciliationResolution,
  { outcome: O }
>;
