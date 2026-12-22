import type { DrizzleTx } from '@openora/core/server';
import type { ReconciliationResolution } from '../../contract/index.js';
import { HeldDepositNotFoundError } from '../deposit/deposit.errors.js';
import { releaseHeldDeposit } from '../deposit/release-held-deposit.js';
import { parseLedgerPairKey } from '../ledger-invariant/ledger-pair-key.js';
import { rebaselinePair } from '../ledger-invariant/rebaseline-pair.js';
import { LEDGER_FINDING_KINDS } from './assert-outcome-allowed.js';
import type { ReconciliationDeps } from './deps.js';
import { ReconciliationOutcomeNotAllowedError } from './reconciliation.errors.js';
import {
  assertLedgerFindingStands,
  plainUncheckedFiling,
  settleCleanLedgerPair,
  backfillDriftOf,
} from './settle-clean-ledger-pair.js';
import { settleByCredit } from './settle-by-credit.js';
import { settleByRefund } from './settle-by-refund.js';
import type { OpenFinding, ResolutionOf, Settlement } from './settlement.js';

export async function settleFinding(
  deps: ReconciliationDeps,
  txn: DrizzleTx,
  open: OpenFinding,
  resolution: ReconciliationResolution,
): Promise<Settlement> {
  switch (resolution.outcome) {
    case 'credited':
      return settleByCredit(deps, txn, open, resolution);
    case 'released':
      return settleByRelease(deps, txn, open);
    case 'refunded':
      return settleByRefund(deps, txn, open, resolution);
    case 'rebaselined':
      return settleByRebaseline(txn, open, resolution);
    case 'dismissed':
      return settleByDismissal(txn, open, resolution);
  }
}

async function settleByRelease(
  deps: ReconciliationDeps,
  txn: DrizzleTx,
  { finding, adminId }: OpenFinding,
): Promise<Settlement> {
  if (!finding.transactionId) {
    throw new HeldDepositNotFoundError();
  }
  const deposit = await releaseHeldDeposit(deps.wallet, txn, finding.transactionId, adminId);
  return {
    resolutionNote: null,
    releasedDeposit: { ...deposit, transactionId: finding.transactionId },
  };
}

async function settleByRebaseline(
  txn: DrizzleTx,
  { finding }: OpenFinding,
  resolution: ResolutionOf<'rebaselined'>,
): Promise<Settlement> {
  const pair = parseLedgerPairKey(finding.externalId);
  if (!pair) {
    throw new ReconciliationOutcomeNotAllowedError(
      finding.kind,
      'rebaselined',
      'not_a_ledger_pair',
    );
  }
  await assertLedgerFindingStands(txn, finding, pair);
  const plainFiling = await plainUncheckedFiling(txn, finding, pair);
  const baseline = await rebaselinePair(txn, pair.walletId, pair.currency, finding.id);
  if (!baseline) {
    throw new ReconciliationOutcomeNotAllowedError(
      finding.kind,
      'rebaselined',
      'unpriced_rows_after_cut',
    );
  }
  return { resolutionNote: resolution.note, plainFiling, baseline };
}

async function settleByDismissal(
  txn: DrizzleTx,
  { finding }: OpenFinding,
  resolution: ResolutionOf<'dismissed'>,
): Promise<Settlement> {
  if (!LEDGER_FINDING_KINDS.has(finding.kind)) {
    return { resolutionNote: resolution.note };
  }
  const { check: cleanCheck, baseline } = await settleCleanLedgerPair(txn, finding);
  return {
    resolutionNote: resolution.note,
    cleanCheck,
    baseline,
    filedDrift: backfillDriftOf(finding),
  };
}
