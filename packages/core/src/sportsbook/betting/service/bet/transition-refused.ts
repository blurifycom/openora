import type { SportsbookTransactionKind } from '../../contract/index.js';
import type { SportsbookBetRow } from '../../schema/index.js';
import { LedgerRefusal } from './bet.errors.js';
import type { TxKey } from './bet.types.js';

export function transitionRefused(
  { provider, providerTxId }: TxKey,
  kind: SportsbookTransactionKind,
  bet: SportsbookBetRow | undefined,
): LedgerRefusal {
  return new LedgerRefusal('illegal_transition', {
    kind: 'provider_mismatch',
    dedupeKey: `provider_mismatch:${provider}:${providerTxId}`,
    provider,
    betId: bet?.id ?? null,
    userId: bet?.userId ?? null,
    detail: {
      providerTxId,
      requested: kind,
      betStatus: bet?.status ?? null,
      betVersion: bet?.version ?? null,
    },
  });
}
