import { LedgerRefusal } from './bet.errors.js';
import type { TxKey } from './bet.types.js';

export const ALIGN_TX_PREFIX = 'core-align:';

export function providerRequest<T extends TxKey>(args: T): T {
  if (!args.providerTxId.startsWith(ALIGN_TX_PREFIX)) {
    return args;
  }
  throw new LedgerRefusal('fingerprint_mismatch', {
    kind: 'fingerprint_mismatch',
    dedupeKey: `fingerprint_mismatch:${args.provider}:${args.providerTxId}`,
    provider: args.provider,
    detail: { providerTxId: args.providerTxId, reserved: true },
  });
}
