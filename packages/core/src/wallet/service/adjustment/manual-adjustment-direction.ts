import type { ManualAdjustmentDirection } from '../../contract/index.js';
import type { WalletTransaction } from '../../schema/index.js';

export const MANUAL_ADJUSTMENT_TYPE_VALUES = ['manual_credit', 'manual_debit'] as const;

export const MANUAL_ADJUSTMENT_TYPES: ReadonlySet<string> = new Set(MANUAL_ADJUSTMENT_TYPE_VALUES);

export function manualAdjustmentDirection(
  tx: Pick<WalletTransaction, 'type' | 'direction'>,
): ManualAdjustmentDirection {
  return tx.direction ?? (tx.type === 'manual_credit' ? 'credit' : 'debit');
}
