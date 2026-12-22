import type { SportsbookTransactionKind } from '../../contract/index.js';
import type { SportsbookBetRow } from '../../schema/index.js';
import { LedgerRefusal } from './bet.errors.js';
import type { TxKey } from './bet.types.js';

export function alignTxId(
  bet: Pick<SportsbookBetRow, 'id'>,
  version: number,
  kind: SportsbookTransactionKind,
): string {
  return `${ALIGN_TX_PREFIX}${bet.id}:v${version}:${kind}`;
}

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
