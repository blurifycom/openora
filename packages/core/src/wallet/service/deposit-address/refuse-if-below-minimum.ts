import { type DrizzleTx, isPositiveMoney, moneyCompare } from '@openora/core/server';
import { selectDepositAssets, depositFloor } from '../deposit/assert-depositable.js';
import type { DepositEvent, DepositOutcome } from '../deposit/deposit.types.js';
import { lockVendorDeposit } from '../reconciliation-finding/insert-finding.js';
import {
  recordReconciliationFindingInTransaction,
  OUT_OF_CYCLE_RUN_ID,
} from '../reconciliation-finding/record-reconciliation-finding.js';
import type { WalletDeps } from '../shared/deps.js';
import { findAttributableDepositAddress } from './deposit-address-owner.js';
import { isDepositSettled } from './find-deposit-by-provider-ref.js';
import { isAddressCurrencyMismatch } from './is-address-currency-mismatch.js';
import { depositStatusesSeen, recordDepositOutcome } from './record-deposit-status.js';
import { reportedNetwork } from './reported-network.js';

export async function recordDepositIfBelowMinimum(
  deps: WalletDeps,
  event: DepositEvent,
): Promise<boolean> {
  const depositAddress = await findAttributableDepositAddress(deps, event);
  if (!depositAddress || isAddressCurrencyMismatch(event, depositAddress)) {
    return false;
  }
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(depositAddress.userId);
  const { providerName } = depositAddress;
  return deps.drizzle.db.transaction(async (txn) => {
    await lockVendorDeposit(txn, providerName, event.externalId);
    if (await isDepositSettled(txn, providerName, event.externalId)) {
      return false;
    }
    return refuseIfBelowMinimum(deps, txn, { event, depositAddress, playerId });
  });
}

export async function refuseIfBelowMinimum(
  deps: WalletDeps,
  txn: DrizzleTx,
  deposit: Omit<DepositOutcome, 'event' | 'network' | 'detail'> & { event: DepositEvent },
): Promise<boolean> {
  const { event, depositAddress } = deposit;
  const { providerName } = depositAddress;
  const seen = await depositStatusesSeen(txn, providerName, event.externalId);
  if (seen.has('below_minimum')) {
    return true;
  }
  const network = await reportedNetwork(deps, event, txn);
  const assets = await selectDepositAssets(event.currency, txn);
  const floor = depositFloor(assets, network ?? undefined) ?? depositFloor(assets);
  const refused =
    !isPositiveMoney(event.amount) ||
    (floor !== undefined && moneyCompare(event.amount, floor.minDeposit) < 0);
  if (!refused) {
    return false;
  }
  await recordDepositOutcome(deps, txn, 'below_minimum', {
    ...deposit,
    network,
    detail: { minDeposit: floor?.minDeposit ?? null },
  });
  await recordReconciliationFindingInTransaction(
    txn,
    {
      runId: OUT_OF_CYCLE_RUN_ID,
      providerName,
      kind: 'below_minimum_deposit',
      currency: event.currency,
      network,
      amount: event.amount,
      address: event.address,
      tag: event.tag ?? null,
      txHash: event.txHash,
      sourceAddress: event.sourceAddress ?? null,
      externalId: event.externalId,
      detail: floor ? `asset minimum ${floor.minDeposit}` : null,
    },
    deps.audit,
  );
  return true;
}
