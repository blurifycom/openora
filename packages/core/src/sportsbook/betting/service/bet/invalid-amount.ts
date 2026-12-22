import type { SportsbookFindingArgs } from '../shared/file-finding.js';
import { LedgerRefusal } from './bet.errors.js';
import type { TxKey } from './bet.types.js';

export function invalidAmount(
  { provider, providerTxId }: TxKey,
  detail: Record<string, unknown>,
  owner: Pick<SportsbookFindingArgs, 'betId' | 'userId'> = {},
): LedgerRefusal {
  return new LedgerRefusal('invalid_amount', {
    kind: 'invalid_amount',
    dedupeKey: `invalid_amount:${provider}:${providerTxId}`,
    provider,
    ...owner,
    detail: { providerTxId, ...detail },
  });
}
