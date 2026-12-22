import { eq } from 'drizzle-orm';
import type { User, ClientMeta } from '@openora/core/contracts';
import { findOneOrThrow } from '@openora/core/server';
import type { TransactionResult } from '../../contract/index.js';
import { wallet } from '../../schema/index.js';
import { requireWhitelistedWalletId } from '../address-book/require-whitelisted-wallet-id.js';
import { assertAddressNotBlocked } from '../shared/assert-address-not-blocked.js';
import { assetsForCurrency } from '../shared/assets-for-currency.js';
import { balanceKey } from '../shared/balance-key.js';
import { stampBalanceAfter } from '../shared/credit-wallet-balance.js';
import { debitWalletBalance } from '../shared/debit-wallet-balance.js';
import { type WalletDeps, rateLimit } from '../shared/deps.js';
import {
  findByIdempotencyKey,
  namespacedIdempotencyKey,
  assertSameIdempotentRequest,
  insertIdempotentTransaction,
} from '../shared/insert-idempotent-transaction.js';
import { resolveRail } from '../shared/payment-adapter-for.js';
import { readWalletBalance } from '../shared/read-wallet-balance.js';
import { WalletNotFoundError, InsufficientBalanceError } from '../shared/shared.errors.js';
import { pricePendingNow } from '../turnover/price-pending-now.js';
import { assertOutflow } from '../turnover/assert-outflow.js';
import { assertDestinationAddressMatured } from './assert-destination-address-matured.js';
import { assertWithdrawalPin } from './assert-withdrawal-pin.js';
import { isWithdrawalHeld } from './is-withdrawal-held.js';
import { assertWithdrawalsNotLocked } from './is-withdrawal-locked.js';
import { assertKycForWithdrawal } from './kyc-blocks-withdrawal.js';
import { resolveWithdrawalNetwork } from './resolve-withdrawal-network.js';
import {
  assertAboveMinimumWithdrawal,
  withdrawalFeeFor,
  assertPayablePrecision,
} from './withdrawal-fee-for.js';
import { DestinationAddressRequiredError, WithdrawalHeldError } from './withdrawal.errors.js';

const WITHDRAW_IDEMPOTENCY_NAMESPACE = 'withdraw';

async function findCommittedWithdrawal(
  deps: WalletDeps,
  {
    userId,
    idempotencyKey,
    amount,
    currency,
  }: {
    userId: User['id'];
    idempotencyKey: string | undefined;
    amount: string;
    currency: string;
  },
): Promise<TransactionResult | null> {
  if (!idempotencyKey) {
    return null;
  }
  const [owned] = await deps.drizzle.db
    .select({ id: wallet.id })
    .from(wallet)
    .where(eq(wallet.userId, userId));
  if (!owned) {
    return null;
  }
  const existing = await findByIdempotencyKey(
    deps.drizzle.db,
    owned.id,
    namespacedIdempotencyKey(WITHDRAW_IDEMPOTENCY_NAMESPACE, idempotencyKey),
  );
  if (!existing) {
    return null;
  }
  assertSameIdempotentRequest(existing, amount, currency);
  return { transactionId: existing.id, status: existing.status };
}

export async function withdraw(
  deps: WalletDeps,
  {
    userId,
    amount,
    currency,
    network,
    idempotencyKey,
    destinationAddress,
    destinationTag,
    withdrawalPin,
    acknowledgedBonusGrantIds,
    ip,
    userAgent,
  }: {
    userId: User['id'];
    amount: string;
    currency: string;
    network?: string;
    idempotencyKey?: string;
    destinationAddress?: string;
    destinationTag?: string;
    withdrawalPin?: string;
    acknowledgedBonusGrantIds?: readonly string[] | undefined;
  } & ClientMeta,
): Promise<TransactionResult> {
  await rateLimit(deps, userId);
  await assertAddressNotBlocked(deps, ip);
  const committed = await findCommittedWithdrawal(deps, {
    userId,
    idempotencyKey,
    amount,
    currency,
  });
  if (committed) {
    return committed;
  }
  await assertWithdrawalPin(deps, userId, withdrawalPin, { ip, userAgent });
  await assertWithdrawalsNotLocked(deps, userId);
  await assertKycForWithdrawal(deps, userId, { amount, currency }, { ip, userAgent });
  const rail = resolveRail(deps, currency);
  if (rail === 'crypto' && !destinationAddress) {
    throw new DestinationAddressRequiredError();
  }
  const assets = await assetsForCurrency(deps, currency);
  const settlementNetwork = resolveWithdrawalNetwork(assets, currency, network);
  assertAboveMinimumWithdrawal(assets, amount, currency, settlementNetwork);
  const fee = withdrawalFeeFor(assets, amount, currency, settlementNetwork);
  if (settlementNetwork !== null) {
    assertPayablePrecision(
      deps.payment.withdrawalDecimals?.(currency, settlementNetwork) ?? null,
      [amount, fee],
      currency,
      settlementNetwork,
    );
  }
  const destinationWalletId = await requireWhitelistedWalletId(
    deps,
    userId,
    currency,
    settlementNetwork,
    destinationAddress,
    destinationTag,
  );
  if (destinationAddress) {
    await assertDestinationAddressMatured(
      deps,
      userId,
      currency,
      settlementNetwork,
      destinationAddress,
      destinationTag,
    );
  }
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);
  if (deps.turnover) {
    await pricePendingNow(deps.turnover, userId);
  }

  return deps.drizzle.db.transaction(async (txn) => {
    const current = findOneOrThrow(
      await txn.select().from(wallet).where(eq(wallet.userId, userId)).for('update'),
      new WalletNotFoundError(userId),
    );
    if (idempotencyKey) {
      const existing = await findByIdempotencyKey(
        txn,
        current.id,
        namespacedIdempotencyKey(WITHDRAW_IDEMPOTENCY_NAMESPACE, idempotencyKey),
      );
      if (existing) {
        assertSameIdempotentRequest(existing, amount, currency);
        return { transactionId: existing.id, status: existing.status };
      }
    }
    if (await isWithdrawalHeld(deps, txn, userId)) {
      throw new WithdrawalHeldError();
    }

    const { row, replayed } = await insertIdempotentTransaction(deps, txn, {
      namespace: WITHDRAW_IDEMPOTENCY_NAMESPACE,
      userId,
      walletId: current.id,
      rawIdempotencyKey: idempotencyKey,
      amount,
      currency,
      values: {
        walletId: current.id,
        type: 'withdrawal',
        amount,
        currency,
        status: 'pending',
        direction: 'debit',
        rail,
        network: settlementNetwork,
        destinationAddress: destinationAddress ?? null,
        destinationTag: destinationTag ?? null,
        destinationWalletId,
        fee,
      },
    });

    if (replayed) {
      return { transactionId: row.id, status: row.status };
    }

    const [debited] = await debitWalletBalance(txn, current.id, currency, amount);
    if (!debited) {
      throw new InsufficientBalanceError(
        await readWalletBalance(txn, current.id, currency),
        amount,
      );
    }
    await stampBalanceAfter(txn, row.id, debited.amount);
    const forfeitContext = {
      actor: { id: userId, isAdmin: false },
      note: `withdrawal ${row.id}`,
      meta: { ip: ip ?? null, userAgent: userAgent ?? null },
      acknowledgedGrantIds: acknowledgedBonusGrantIds ?? [],
    };
    await (deps.bonusFundLocks
      ? deps.bonusFundLocks.onOutflow(txn, {
          userId,
          currency: balanceKey(currency),
          amount,
          balanceAfter: debited.amount,
          outflow: 'withdrawal',
          ...forfeitContext,
        })
      : deps.bonusLifecycle?.forfeitHeld(txn, {
          userId,
          reason: 'withdrawal_while_active',
          ...forfeitContext,
        }));
    if (deps.turnover) {
      await assertOutflow(deps.turnover, txn, { userId, outflow: 'withdrawal' });
    }

    await deps.events.emitInTransaction(txn, 'wallet.withdrawal.requested', {
      userId,
      playerId,
      amount,
      currency,
      transactionId: row.id,
      rail,
      network: settlementNetwork,
      destinationAddress: destinationAddress ?? null,
      destinationTag: destinationTag ?? null,
      ip: ip ?? null,
      userAgent: userAgent ?? null,
    });

    return { transactionId: row.id, status: row.status };
  });
}
