import { eq } from 'drizzle-orm';
import { type PaymentWebhookEvent, DEFAULT_PAYMENT_PROVIDER } from '@openora/core/contracts';
import { MONEY_ZERO } from '@openora/core/server';
import { wallet, walletTransaction } from '../../schema/index.js';
import { depositCompleted } from '../deposit/announce-deposit-completed.js';
import { heldReason, depositHoldReason } from '../deposit/deposit-hold-reason.js';
import {
  recordReconciliationFinding,
  OUT_OF_CYCLE_RUN_ID,
  recordReconciliationFindingInTransaction,
} from '../reconciliation-finding/record-reconciliation-finding.js';
import { lockVendorDeposit, isRefundedDeposit } from '../reconciliation-finding/insert-finding.js';
import { rgDecisionForLandedCredit } from '../reconciliation-finding/rg-decision-for-landed-credit.js';
import { creditAndStampBalance } from '../shared/credit-wallet-balance.js';
import { type WalletDeps, walletLogger } from '../shared/deps.js';
import { openWallet } from '../shared/open-wallet.js';
import { resolveRail } from '../shared/payment-adapter-for.js';
import { referenceSnapshot } from '../shared/reference-snapshot.js';
import { assertRecordableDeposit } from './assert-recordable-deposit.js';
import { findDepositAddressByAddress } from './deposit-address-owner.js';
import { findDepositByProviderRef } from './find-deposit-by-provider-ref.js';
import { isAddressCurrencyMismatch } from './is-address-currency-mismatch.js';
import { refuseIfBelowMinimum } from './refuse-if-below-minimum.js';

export async function creditDepositByAddress(
  deps: WalletDeps,
  event: Extract<PaymentWebhookEvent, { kind: 'deposit' }>,
  providerName: string = DEFAULT_PAYMENT_PROVIDER,
): Promise<void> {
  assertRecordableDeposit(event);
  const depositAddress = await findDepositAddressByAddress(deps, event);
  if (!depositAddress) {
    walletLogger.warn(
      { address: event.address, network: event.network, tag: event.tag },
      'payment webhook: no wallet_deposit_address for inbound deposit',
    );
    await recordReconciliationFinding(
      deps.drizzle.db,
      {
        runId: OUT_OF_CYCLE_RUN_ID,
        providerName,
        kind: 'unattributed_deposit',
        currency: event.currency,
        network: event.network ?? null,
        amount: event.amount,
        address: event.address,
        tag: event.tag ?? null,
        txHash: event.txHash,
        sourceAddress: event.sourceAddress ?? null,
        externalId: event.externalId,
        detail: 'no wallet_deposit_address matched this address/network/tag',
      },
      deps.audit,
    );
    return;
  }
  if (isAddressCurrencyMismatch(event, depositAddress)) {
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
    return;
  }

  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(depositAddress.userId);
  const credit = await deps.drizzle.db.transaction(async (txn) => {
    await lockVendorDeposit(txn, depositAddress.providerName, event.externalId);
    if (await isRefundedDeposit(txn, depositAddress.providerName, event.externalId)) {
      return null;
    }
    const [credited] = await findDepositByProviderRef(
      txn,
      depositAddress.providerName,
      event.externalId,
    );
    if (credited) {
      return {
        transactionId: credited.id,
        holdReason: heldReason(credited),
        refunded: credited.status === 'refunded',
      };
    }
    if (await refuseIfBelowMinimum(deps, txn, { event, depositAddress, playerId })) {
      return 'below_minimum' as const;
    }
    let [walletRecord] = await txn
      .select()
      .from(wallet)
      .where(eq(wallet.userId, depositAddress.userId));
    if (!walletRecord) {
      walletRecord = await openWallet(txn, depositAddress.userId, event.currency);
    }
    const reference = await referenceSnapshot(
      deps,
      txn,
      depositAddress.userId,
      event.amount,
      event.currency,
    );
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

    if (inserted) {
      const payload = {
        userId: depositAddress.userId,
        playerId,
        amount: event.amount,
        currency: event.currency,
        transactionId: inserted.id,
      };
      if (holdReason === null) {
        await creditAndStampBalance(
          txn,
          inserted.id,
          walletRecord.id,
          event.currency,
          event.amount,
        );
        await depositCompleted(deps, txn, payload);
      } else {
        await recordReconciliationFindingInTransaction(
          txn,
          {
            runId: OUT_OF_CYCLE_RUN_ID,
            providerName: depositAddress.providerName,
            kind: 'held_deposit',
            currency: event.currency,
            network: event.network ?? depositAddress.network,
            amount: event.amount,
            address: event.address,
            tag: event.tag ?? null,
            txHash: event.txHash,
            sourceAddress: event.sourceAddress ?? null,
            externalId: event.externalId,
            transactionId: inserted.id,
            detail: `held, not credited: ${holdReason}`,
          },
          deps.audit,
        );
        await deps.events.emitInTransaction(txn, 'wallet.deposit.held', payload);
      }
      return { transactionId: inserted.id, holdReason, refunded: false };
    }

    const [winner] = await findDepositByProviderRef(
      txn,
      depositAddress.providerName,
      event.externalId,
    );
    if (!winner) {
      throw new Error(
        `payment webhook: idempotency conflict but no row found (externalId=${event.externalId})`,
      );
    }
    return {
      transactionId: winner.id,
      holdReason: heldReason(winner),
      refunded: winner.status === 'refunded',
    };
  });
  if (credit === 'below_minimum') {
    return;
  }
  if (credit === null) {
    walletLogger.warn(
      { userId: depositAddress.userId, externalId: event.externalId },
      'payment webhook: deposit was already refunded on chain, not credited',
    );
    return;
  }
  const { transactionId, holdReason, refunded } = credit;

  if (refunded) {
    walletLogger.warn(
      { userId: depositAddress.userId, transactionId, externalId: event.externalId },
      'payment webhook: redelivered deposit was already refunded, not credited',
    );
    return;
  }

  if (holdReason !== null) {
    walletLogger.warn(
      { userId: depositAddress.userId, transactionId, externalId: event.externalId },
      'payment webhook: on-chain deposit held for review, not credited',
    );
    return;
  }

  const rgDecision = await rgDecisionForLandedCredit(
    deps.drizzle.db,
    deps.rgLimits,
    { userId: depositAddress.userId, attempted: MONEY_ZERO, currency: event.currency },
    { externalId: event.externalId, txHash: event.txHash },
  );
  if (rgDecision) {
    await recordReconciliationFinding(
      deps.drizzle.db,
      {
        runId: OUT_OF_CYCLE_RUN_ID,
        providerName: depositAddress.providerName,
        kind: 'rg_limit_breach',
        currency: event.currency,
        network: event.network ?? depositAddress.network,
        amount: event.amount,
        address: event.address,
        tag: event.tag ?? null,
        txHash: event.txHash,
        externalId: event.externalId,
        transactionId,
        detail: `credited past the player's ${rgDecision.period} ${rgDecision.limitType} limit of ${rgDecision.limit} (${rgDecision.used} in the window, this deposit included) - the funds were already on chain`,
      },
      deps.audit,
    );
  }
}
