import { and, eq, sql } from 'drizzle-orm';
import { type DrizzleTx, moneyEquals } from '@openora/core/server';
import {
  type WalletReconciliationFinding as WalletReconciliationFindingRow,
  type Wallet,
  walletReconciliationFinding,
} from '../../schema/index.js';
import {
  parseLedgerBreachKey,
  parseLedgerUncheckedKey,
  LEDGER_FINDING_LABEL,
  ledgerPairKey,
  parseBalanceAtFiling,
  parseLedgerPairKey,
} from '../ledger-invariant/ledger-pair-key.js';
import {
  lockAndEstimateBackfill,
  lockAndCheckLedgerPair,
  type LedgerPairState,
} from '../ledger-invariant/lock-and-check-ledger-pair.js';
import { type BaselineMove, rebaselinePair } from '../ledger-invariant/rebaseline-pair.js';
import {
  type ReconciliationRefusalReason,
  ReconciliationOutcomeNotAllowedError,
} from './reconciliation.errors.js';

export async function assertLedgerFindingStands(
  txn: DrizzleTx,
  finding: WalletReconciliationFindingRow,
  pair: { walletId: Wallet['id']; currency: string },
): Promise<void> {
  const refuse = (reason: ReconciliationRefusalReason) =>
    new ReconciliationOutcomeNotAllowedError(finding.kind, 'rebaselined', reason);
  const isBreach = finding.kind === 'ledger_invariant_breach';
  const breach = isBreach ? parseLedgerBreachKey(finding.externalId) : null;
  const filed = isBreach ? breach : parseLedgerUncheckedKey(finding.externalId);
  if (!filed) {
    throw refuse('not_a_ledger_pair');
  }
  if ('backfillDrift' in filed) {
    const now = await lockAndEstimateBackfill(txn, pair.walletId, pair.currency);
    if (!now) {
      throw refuse('not_a_ledger_pair');
    }
    if (now.baselineId !== null) {
      throw refuse('baseline_moved');
    }
    if (now.drift === null || !moneyEquals(now.drift, filed.backfillDrift)) {
      throw refuse('drift_changed');
    }
    return;
  }
  const now = await lockAndCheckLedgerPair(txn, pair.walletId, pair.currency);
  if (!now) {
    throw refuse('not_a_ledger_pair');
  }
  if (now.baselineId !== filed.baselineId) {
    throw refuse('baseline_moved');
  }
  if (breach && !moneyEquals(now.drift, breach.drift)) {
    throw refuse('drift_changed');
  }
}

export const backfillDriftOf = (finding: WalletReconciliationFindingRow): string | undefined => {
  const filed =
    finding.kind === 'ledger_invariant_unchecked'
      ? parseLedgerUncheckedKey(finding.externalId)
      : null;
  return filed && 'backfillDrift' in filed ? filed.backfillDrift : undefined;
};

export type PlainUncheckedFiling = {
  balanceAtFiling: string | null;
  openBackfillFlags: { externalId: string; drift: string }[];
};

export async function plainUncheckedFiling(
  txn: DrizzleTx,
  finding: WalletReconciliationFindingRow,
  pair: { walletId: Wallet['id']; currency: string },
): Promise<PlainUncheckedFiling | undefined> {
  const filed =
    finding.kind === 'ledger_invariant_unchecked'
      ? parseLedgerUncheckedKey(finding.externalId)
      : null;
  if (!filed || 'backfillDrift' in filed) {
    return undefined;
  }
  const flags = await txn
    .select({ externalId: walletReconciliationFinding.externalId })
    .from(walletReconciliationFinding)
    .where(
      and(
        eq(walletReconciliationFinding.status, 'open'),
        eq(walletReconciliationFinding.kind, 'ledger_invariant_unchecked'),
        eq(walletReconciliationFinding.providerName, LEDGER_FINDING_LABEL),
        sql`starts_with(${walletReconciliationFinding.externalId}, ${`${ledgerPairKey(pair.walletId, pair.currency)}:backfill:`})`,
      ),
    );
  return {
    balanceAtFiling: parseBalanceAtFiling(finding.detail),
    openBackfillFlags: flags.flatMap(({ externalId }) => {
      const flag = parseLedgerUncheckedKey(externalId);
      return externalId && flag && 'backfillDrift' in flag
        ? [{ externalId, drift: flag.backfillDrift }]
        : [];
    }),
  };
}

export async function settleCleanLedgerPair(
  txn: DrizzleTx,
  finding: WalletReconciliationFindingRow,
): Promise<{ check: LedgerPairState; baseline: BaselineMove | null }> {
  const pair = parseLedgerPairKey(finding.externalId);
  const check = pair && (await lockAndCheckLedgerPair(txn, pair.walletId, pair.currency));
  const breach = finding.kind === 'ledger_invariant_breach';
  const refuse = (reason: ReconciliationRefusalReason) =>
    new ReconciliationOutcomeNotAllowedError(finding.kind, 'dismissed', reason);
  if (!pair || !check || check.unpricedRows > 0 || (breach && !moneyEquals(check.drift, '0'))) {
    throw refuse('pair_not_clean');
  }
  if (!breach) {
    return { check, baseline: null };
  }
  const baseline = await rebaselinePair(txn, pair.walletId, pair.currency, finding.id);
  if (!baseline) {
    throw refuse('unpriced_rows_after_cut');
  }
  return { check, baseline };
}
