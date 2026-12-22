import type { AuditWritePort, WalletCommands } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import {
  OUT_OF_CYCLE_RUN_ID,
  recordReconciliationFindingInTransaction,
} from '../reconciliation-finding/record-reconciliation-finding.js';
import { balanceKey } from '../shared/balance-key.js';

export type UnconfirmedLaunch = Parameters<
  NonNullable<WalletCommands['reportUnconfirmedLaunch']>
>[1];

export async function fileUnconfirmedLaunch(
  tx: DrizzleTx,
  { amount, currency, providerName, externalRoundId, transactionId, cause }: UnconfirmedLaunch,
  audit: AuditWritePort,
) {
  const recorded = await recordReconciliationFindingInTransaction(
    tx,
    {
      runId: OUT_OF_CYCLE_RUN_ID,
      kind: 'round_launch_unconfirmed',
      providerName,
      amount,
      currency: balanceKey(currency),
      externalId: externalRoundId,
      transactionId,
      detail: cause,
    },
    audit,
  );
  return { recorded };
}
