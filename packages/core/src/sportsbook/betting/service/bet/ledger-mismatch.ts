import type { SportsbookFindingArgs } from '../shared/file-finding.js';
import { LedgerRefusal } from './bet.errors.js';
import type { TxKey } from './bet.types.js';

export function ledgerMismatch(
  { provider, providerTxId }: TxKey,
  owner: Pick<SportsbookFindingArgs, 'betId' | 'userId'>,
  detail: Record<string, string>,
): LedgerRefusal {
  return new LedgerRefusal('illegal_transition', {
    kind: 'provider_mismatch',
    dedupeKey: `provider_mismatch:${provider}:${providerTxId}`,
    provider,
    ...owner,
    detail: { providerTxId, ...detail },
  });
}
