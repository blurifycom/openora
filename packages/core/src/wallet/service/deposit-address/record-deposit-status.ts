import { and, eq } from 'drizzle-orm';
import {
  DEFAULT_PAYMENT_PROVIDER,
  type WalletDepositStatusEventStatus,
} from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import {
  type WalletDepositStatusEvent,
  walletDepositStatusEvent,
  walletTransaction,
} from '../../schema/index.js';
import type { DepositStatusEvent, DepositOutcome } from '../deposit/deposit.types.js';
import { closeRefusedDepositFindings } from '../reconciliation-checks/close-findings.js';
import { lockVendorDeposit } from '../reconciliation-finding/insert-finding.js';
import { type WalletDeps, walletLogger } from '../shared/deps.js';
import { assertRecordableDeposit } from './assert-recordable-deposit.js';
import { findAttributableDepositAddress } from './deposit-address-owner.js';
import { isDepositSettled } from './is-deposit-settled.js';
import { isAddressCurrencyMismatch } from './is-address-currency-mismatch.js';
import { findLedgerDeposit } from './land-on-ledger-row.js';
import { reportedNetwork } from './reported-network.js';

export function depositStatusIsNoOp(
  seen: ReadonlySet<WalletDepositStatusEventStatus>,
  status: WalletDepositStatusEventStatus,
) {
  return (
    seen.has('below_minimum') || seen.has(status) || (status === 'detected' && seen.has('failed'))
  );
}

export async function recordDepositStatus(
  deps: WalletDeps,
  event: DepositStatusEvent,
  reportedBy: string = DEFAULT_PAYMENT_PROVIDER,
): Promise<void> {
  assertRecordableDeposit(event);
  if (await recordWaitingDepositStatus(deps, event, reportedBy)) {
    return;
  }
  const depositAddress = await findAttributableDepositAddress(deps, event);
  if (!depositAddress || isAddressCurrencyMismatch(event, depositAddress)) {
    walletLogger.warn(
      { externalId: event.externalId, network: event.network, status: event.status },
      'payment webhook: deposit status event names no single player or its address is in another currency, ignored',
    );
    return;
  }
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(depositAddress.userId);
  const { providerName } = depositAddress;
  await deps.drizzle.db.transaction(async (txn) => {
    await lockVendorDeposit(txn, providerName, event.externalId);
    if (await isDepositSettled(txn, providerName, event.externalId)) {
      return;
    }
    const seen = await depositStatusesSeen(txn, providerName, event.externalId);
    if (depositStatusIsNoOp(seen, event.status)) {
      return;
    }
    await recordDepositOutcome(deps, txn, event.status, {
      event,
      network: await reportedNetwork(deps, event, txn),
      owner: depositAddress,
      playerId,
      detail: event.vendorStatus ? { vendorStatus: event.vendorStatus } : {},
    });
  });
}

async function recordWaitingDepositStatus(
  deps: WalletDeps,
  event: DepositStatusEvent,
  providerName: string,
): Promise<boolean> {
  return deps.drizzle.db.transaction(async (txn) => {
    await lockVendorDeposit(txn, providerName, event.externalId);
    const row = await findLedgerDeposit(txn, providerName, event.externalId);
    if (row?.status !== 'pending') {
      return row !== undefined;
    }
    const seen = await depositStatusesSeen(txn, providerName, event.externalId);
    if (depositStatusIsNoOp(seen, event.status)) {
      return true;
    }
    await recordDepositOutcome(deps, txn, event.status, {
      event,
      network: event.network ?? row.network,
      owner: { userId: row.userId, providerName },
      playerId: await deps.identityReader.getPlayerIdByUserId(row.userId, txn),
      detail: {
        transactionId: row.id,
        ...(event.vendorStatus ? { vendorStatus: event.vendorStatus } : {}),
      },
    });
    if (event.status === 'failed') {
      await txn
        .update(walletTransaction)
        .set({ status: 'failed' })
        .where(eq(walletTransaction.id, row.id));
      await closeRefusedDepositFindings(deps, txn, row.id);
    }
    return true;
  });
}

export async function depositStatusesSeen(
  txn: DrizzleTx,
  providerName: string,
  externalId: WalletDepositStatusEvent['externalId'],
) {
  const rows = await txn
    .select({ status: walletDepositStatusEvent.status })
    .from(walletDepositStatusEvent)
    .where(
      and(
        eq(walletDepositStatusEvent.providerName, providerName),
        eq(walletDepositStatusEvent.externalId, externalId),
      ),
    );
  return new Set(rows.map((row) => row.status));
}

export async function recordDepositOutcome(
  deps: WalletDeps,
  txn: DrizzleTx,
  status: WalletDepositStatusEventStatus,
  { event, network, owner, playerId, detail }: DepositOutcome,
) {
  const { providerName } = owner;
  const { externalId, amount, currency } = event;
  const [inserted] = await txn
    .insert(walletDepositStatusEvent)
    .values({ providerName, externalId, status })
    .onConflictDoNothing()
    .returning({ id: walletDepositStatusEvent.id });
  if (!inserted) {
    return;
  }
  await deps.audit.recordInTransaction(txn, {
    actorType: 'system',
    action: `wallet.deposit.${status}`,
    resourceType: playerId ? 'player' : 'user',
    resourceId: playerId ?? owner.userId,
    ...(status === 'detected' ? {} : { result: 'failure' }),
    after: {
      providerName,
      externalId,
      amount,
      currency,
      network,
      ...detail,
    },
  });
}
