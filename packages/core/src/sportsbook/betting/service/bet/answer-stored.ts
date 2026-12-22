import type { SportsbookBetStatus } from '@openora/core/contracts';
import type { SportsbookTransactionKind } from '../../contract/index.js';
import type { SportsbookBetTransactionRow } from '../../schema/index.js';
import { LedgerRefusal } from './bet.errors.js';
import type { LedgerResult } from './bet.types.js';

const STATUS_AFTER = {
  reserve: 'reserved',
  confirm: 'accepted',
  cancel: 'cancelled',
  settle: 'settled',
  reopen: 'accepted',
} as const satisfies Record<SportsbookTransactionKind, SportsbookBetStatus>;

export function answerStored(
  stored: SportsbookBetTransactionRow,
  fingerprint: string,
  kind: SportsbookTransactionKind,
): LedgerResult {
  if (stored.fingerprint !== fingerprint) {
    throw new LedgerRefusal('fingerprint_mismatch', {
      kind: 'fingerprint_mismatch',
      dedupeKey: `fingerprint_mismatch:${stored.provider}:${stored.providerTxId}`,
      provider: stored.provider,
      betId: stored.betId,
      userId: stored.userId,
      detail: { providerTxId: stored.providerTxId, storedKind: stored.kind, requestedKind: kind },
    });
  }
  return {
    outcome: {
      status: 'replayed',
      betId: stored.betId,
      betStatus: stored.betId ? STATUS_AFTER[stored.kind] : null,
      betVersion: stored.betId ? stored.betVersion : null,
      balance: stored.balanceAfter,
      currency: stored.currency,
    },
  };
}
