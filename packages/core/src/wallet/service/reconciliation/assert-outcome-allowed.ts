import { eq } from 'drizzle-orm';
import type { WalletReconciliationFindingKind } from '@openora/core/contracts';
import type { ReconciliationResolution } from '../../contract/index.js';
import {
  type WalletReconciliationFinding as WalletReconciliationFindingRow,
  walletReconciliationFinding,
} from '../../schema/index.js';
import type { ReconciliationDeps } from './deps.js';
import {
  type ReconciliationRefusalReason,
  ReconciliationOutcomeNotAllowedError,
} from './reconciliation.errors.js';

const REFUNDABLE_FINDING_KINDS: ReadonlySet<WalletReconciliationFindingKind> = new Set([
  'held_deposit',
  'missing_deposit',
  'unattributed_deposit',
  'below_minimum_deposit',
]);

export const LEDGER_FINDING_KINDS: ReadonlySet<WalletReconciliationFindingKind> = new Set([
  'ledger_invariant_breach',
  'ledger_invariant_unchecked',
]);

const SUPER_ADMIN_DISMISSAL_KINDS: ReadonlySet<WalletReconciliationFindingKind> = new Set([
  ...LEDGER_FINDING_KINDS,
  'ledger_request_mismatch',
  'ledger_unrequested_transaction',
]);

const DISMISS_ONLY_FINDING_KINDS: ReadonlySet<WalletReconciliationFindingKind> = new Set([
  'stuck_withdrawal_requested',
  'stuck_withdrawal_approved',
  'stuck_withdrawal_processing',
  'ledger_request_mismatch',
  'ledger_unrequested_transaction',
  'rg_limit_breach',
  'stuck_sweep',
  'unconfigured_asset',
  'play_eligibility_drift',
  'rg_limits_drift',
  'outbox_relay_lag',
  'event_dead_letters',
]);

export type HeldRowType = 'withdrawal' | 'swap_out';

export const HELD_ROW_SETTLED_BY_CREDIT: Partial<
  Record<
    WalletReconciliationFindingKind,
    { type: HeldRowType; refusal: ReconciliationRefusalReason }
  >
> = {
  unknown_at_provider: { type: 'withdrawal', refusal: 'withdrawal_not_processing' },
  stuck_swap: { type: 'swap_out', refusal: 'swap_not_processing' },
};

export function assertOutcomeAllowed(
  kind: WalletReconciliationFindingKind,
  outcome: ReconciliationResolution['outcome'],
): void {
  const allowed =
    kind === 'held_deposit'
      ? outcome === 'released' || outcome === 'refunded'
      : DISMISS_ONLY_FINDING_KINDS.has(kind)
        ? outcome === 'dismissed'
        : LEDGER_FINDING_KINDS.has(kind)
          ? outcome === 'rebaselined' || outcome === 'dismissed'
          : outcome === 'credited' ||
            outcome === 'dismissed' ||
            (outcome === 'refunded' && REFUNDABLE_FINDING_KINDS.has(kind));
  if (!allowed) {
    throw new ReconciliationOutcomeNotAllowedError(kind, outcome);
  }
}

export async function isLedgerFinding(
  deps: ReconciliationDeps,
  id: WalletReconciliationFindingRow['id'],
): Promise<boolean> {
  const [row] = await deps.drizzle.db
    .select({ kind: walletReconciliationFinding.kind })
    .from(walletReconciliationFinding)
    .where(eq(walletReconciliationFinding.id, id));
  return row !== undefined && SUPER_ADMIN_DISMISSAL_KINDS.has(row.kind);
}
