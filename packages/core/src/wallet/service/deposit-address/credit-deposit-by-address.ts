import { eq } from 'drizzle-orm';
import { type Player, DEFAULT_PAYMENT_PROVIDER } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { type WalletDepositAddress, wallet, walletTransaction } from '../../schema/index.js';
import type { DepositEvent } from '../deposit/deposit.types.js';
import { depositHoldReason } from '../deposit/deposit-hold-reason.js';
import { fillUnreadableFinding } from '../reconciliation-finding/fill-unreadable-finding.js';
import {
  recordReconciliationFinding,
  OUT_OF_CYCLE_RUN_ID,
  recordReconciliationFindingInTransaction,
} from '../reconciliation-finding/record-reconciliation-finding.js';
import { lockVendorDeposit, isRefundedDeposit } from '../reconciliation-finding/insert-finding.js';
import { type WalletDeps, walletLogger } from '../shared/deps.js';
import { openWallet } from '../shared/open-wallet.js';
import { resolveRail } from '../shared/payment-adapter-for.js';
import { referenceSnapshot } from '../shared/reference-snapshot.js';
import { applyLandedDeposit, recordRgBreachOnCredit } from './apply-landed-deposit.js';
import { assertRecordableDeposit } from './assert-recordable-deposit.js';
import { findDepositAddressByAddress } from './deposit-address-owner.js';
import { isAddressCurrencyMismatch } from './is-address-currency-mismatch.js';
import { type DepositLanding, findLedgerDeposit, landOnLedgerRow } from './land-on-ledger-row.js';
import { refuseIfBelowMinimum } from './refuse-if-below-minimum.js';

type AddressDeposit = {
  event: DepositEvent;
  depositAddress: WalletDepositAddress;
  playerId: Player['id'] | null;
};

export async function creditDepositByAddress(
  deps: WalletDeps,
  event: DepositEvent,
  providerName: string = DEFAULT_PAYMENT_PROVIDER,
): Promise<void> {
  assertRecordableDeposit(event);
  const depositAddress = await findDepositAddressByAddress(deps, event);
  if (depositAddress && isAddressCurrencyMismatch(event, depositAddress)) {
    await recordCurrencyMismatch(deps, event, depositAddress);
    return;
  }
  const playerId = depositAddress
    ? await deps.identityReader.getPlayerIdByUserIdSafe(depositAddress.userId)
    : null;
  const landing = await deps.drizzle.db.transaction((txn) =>
    depositAddress
      ? commitAddressDeposit(deps, txn, { event, depositAddress, playerId })
      : commitDepositWithoutAddress(deps, txn, event, providerName),
  );
  if (landing.refusal !== null) {
    walletLogger.warn(
      {
        userId: landing.owner?.userId,
        transactionId: landing.transactionId,
        externalId: event.externalId,
      },
      `payment webhook: deposit not credited, ${landing.refusal}`,
    );
    return;
  }
  await recordRgBreachOnCredit(deps, {
    event,
    owner: landing.owner,
    transactionId: landing.transactionId,
  });
}

async function commitDepositWithoutAddress(
  deps: WalletDeps,
  txn: DrizzleTx,
  event: DepositEvent,
  providerName: string,
): Promise<DepositLanding> {
  await lockVendorDeposit(txn, providerName, event.externalId);
  const recorded = await findLedgerDeposit(txn, providerName, event.externalId);
  if (recorded) {
    return landOnLedgerRow(deps, txn, event, recorded);
  }
  await recordUnattributedDeposit(deps, txn, event, providerName);
  return { refusal: 'no wallet_deposit_address matched' };
}

async function recordUnattributedDeposit(
  deps: Pick<WalletDeps, 'audit'>,
  txn: DrizzleTx,
  event: DepositEvent,
  providerName: string,
) {
  walletLogger.warn(
    { address: event.address, network: event.network, tag: event.tag },
    'payment webhook: no wallet_deposit_address for inbound deposit',
  );
  const finding = {
    runId: OUT_OF_CYCLE_RUN_ID,
    providerName,
    kind: 'unattributed_deposit' as const,
    currency: event.currency,
    network: event.network ?? null,
    amount: event.amount,
    address: event.address,
    tag: event.tag ?? null,
    txHash: event.txHash,
    sourceAddress: event.sourceAddress ?? null,
    externalId: event.externalId,
    detail: 'no wallet_deposit_address matched this address/network/tag',
  };
  if (!(await recordReconciliationFindingInTransaction(txn, finding, deps.audit))) {
    await fillUnreadableFinding(txn, finding, deps.audit);
  }
}

async function recordCurrencyMismatch(
  deps: Pick<WalletDeps, 'drizzle' | 'audit'>,
  event: DepositEvent,
  depositAddress: WalletDepositAddress,
) {
  walletLogger.warn(
    {
      address: event.address,
      eventCurrency: event.currency,
      addressCurrency: depositAddress.currency,
    },
    'payment webhook: currency mismatch for inbound deposit',
  );
  await recordReconciliationFinding(
    deps.drizzle.db,
    {
      runId: OUT_OF_CYCLE_RUN_ID,
      providerName: depositAddress.providerName,
      kind: 'currency_mismatch',
      currency: event.currency,
      network: event.network ?? depositAddress.network,
      amount: event.amount,
      address: event.address,
      tag: event.tag ?? null,
      txHash: event.txHash,
      sourceAddress: event.sourceAddress ?? null,
      externalId: event.externalId,
      detail: `currency mismatch: event reported ${event.currency}, address issued for ${depositAddress.currency}`,
    },
    deps.audit,
  );
}

async function commitAddressDeposit(
  deps: WalletDeps,
  txn: DrizzleTx,
  deposit: AddressDeposit,
): Promise<DepositLanding> {
  const { event, depositAddress, playerId } = deposit;
  const { providerName } = depositAddress;
  await lockVendorDeposit(txn, providerName, event.externalId);
  if (await isRefundedDeposit(txn, providerName, event.externalId)) {
    return { refusal: 'it was already refunded on chain', owner: depositAddress };
  }
  const recorded = await findLedgerDeposit(txn, providerName, event.externalId);
  if (recorded) {
    return landOnLedgerRow(deps, txn, event, recorded);
  }
  if (await refuseIfBelowMinimum(deps, txn, { event, owner: depositAddress, playerId })) {
    return { refusal: 'it is below the asset minimum', owner: depositAddress };
  }
  const { inserted, holdReason, walletId } = await insertAddressDeposit(deps, txn, deposit);
  if (!inserted) {
    throw new Error(
      `payment webhook: idempotency conflict but no deposit row found (externalId=${event.externalId})`,
    );
  }
  const transactionId = inserted.id;
  await applyLandedDeposit(
    deps,
    txn,
    { event, owner: depositAddress, playerId },
    { transactionId, walletId, holdReason },
  );
  return {
    refusal: holdReason === null ? null : 'it is held for review',
    owner: depositAddress,
    transactionId,
  };
}

async function insertAddressDeposit(
  deps: WalletDeps,
  txn: DrizzleTx,
  { event, depositAddress }: AddressDeposit,
) {
  const [existingWallet] = await txn
    .select()
    .from(wallet)
    .where(eq(wallet.userId, depositAddress.userId));
  const walletRecord =
    existingWallet ?? (await openWallet(txn, depositAddress.userId, event.currency));
  const reference = await referenceSnapshot(deps, txn, {
    userId: depositAddress.userId,
    amount: event.amount,
    currency: event.currency,
  });
  const holdReason = await depositHoldReason(deps, txn, depositAddress.userId, event);
  const [inserted] = await txn
    .insert(walletTransaction)
    .values({
      ...reference,
      walletId: walletRecord.id,
      type: 'deposit',
      amount: event.amount,
      currency: event.currency,
      status: holdReason === null ? 'completed' : 'on_hold',
      reviewReason: holdReason,
      direction: 'credit',
      rail: resolveRail(deps, event.currency),
      network: event.network ?? depositAddress.network,
      providerName: depositAddress.providerName,
      providerRefId: event.externalId,
      destinationAddress: event.address,
      txHash: event.txHash,
    })
    .onConflictDoNothing()
    .returning();
  return { inserted, holdReason, walletId: walletRecord.id };
}
