import type { SportsbookTransactionKind } from '../../contract/index.js';
import type { SportsbookBetRow } from '../../schema/index.js';
import { ALIGN_TX_PREFIX } from './provider-request.js';

export function alignTxId(
  bet: Pick<SportsbookBetRow, 'id'>,
  version: number,
  kind: SportsbookTransactionKind,
): string {
  return `${ALIGN_TX_PREFIX}${bet.id}:v${version}:${kind}`;
}
