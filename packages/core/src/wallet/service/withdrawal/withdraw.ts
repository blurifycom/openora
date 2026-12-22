import { eq } from 'drizzle-orm';
import type { User, Player, ClientMeta, WalletRail } from '@openora/core/contracts';
import { findOneOrThrow, type DrizzleTx } from '@openora/core/server';
import type { TransactionResult } from '../../contract/index.js';
import { type Wallet, type WalletTransaction, wallet } from '../../schema/index.js';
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

type WithdrawalRequest = {
  userId: User['id'];
  amount: string;
  currency: string;
  network?: string;
  idempotencyKey?: string;
  destinationAddress?: string;
  destinationTag?: string;
  withdrawalPin?: string;
  acknowledgedBonusGrantIds?: readonly string[] | undefined;
} & ClientMeta;

type PricedWithdrawal = WithdrawalRequest & {
  rail: WalletRail;
  settlementNetwork: string | null;
  fee: string | null;
  destinationWalletId: string | null;
  playerId: Player['id'] | null;
};

export async function withdraw(
  deps: WalletDeps,
  request: WithdrawalRequest,
): Promise<TransactionResult> {
  const { userId, amount, currency, idempotencyKey, ip } = request;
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
  await assertPlayerMayWithdraw(deps, request);
  const quote = await quoteWithdrawal(deps, request);
  const destinationWalletId = await assertPayableDestination(
    deps,
    request,
    quote.settlementNetwork,
  );
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);
  if (deps.turnover) {
    await pricePendingNow(deps.turnover, userId);
  }

  return deps.drizzle.db.transaction((txn) =>
    commitWithdrawal(deps, txn, { ...request, ...quote, destinationWalletId, playerId }),
  );
}

async function assertPlayerMayWithdraw(
  deps: WalletDeps,
  { userId, amount, currency, withdrawalPin, ip, userAgent }: WithdrawalRequest,
) {
  await assertWithdrawalPin(deps, userId, withdrawalPin, { ip, userAgent });
  await assertWithdrawalsNotLocked(deps, userId);
  await assertKycForWithdrawal(deps, userId, { amount, currency }, { ip, userAgent });
}

async function quoteWithdrawal(
  deps: WalletDeps,
  { amount, currency, network, destinationAddress }: WithdrawalRequest,
) {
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
  return { rail, settlementNetwork, fee };
}

async function assertPayableDestination(
  deps: WalletDeps,
  { userId, currency, destinationAddress, destinationTag }: WithdrawalRequest,
  network: string | null,
) {
  const destinationWalletId = await requireWhitelistedWalletId(deps, {
    userId,
    currency,
    network,
    destinationAddress,
    destinationTag,
  });
  if (destinationAddress) {
    await assertDestinationAddressMatured(deps, {
      userId,
      currency,
      network,
      address: destinationAddress,
      destinationTag,
    });
  }
  return destinationWalletId;
}

async function commitWithdrawal(
  deps: WalletDeps,
  txn: DrizzleTx,
  withdrawal: PricedWithdrawal,
): Promise<TransactionResult> {
  const { userId, amount, currency, idempotencyKey } = withdrawal;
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

  const { row, replayed } = await insertPendingWithdrawal(deps, txn, current.id, withdrawal);

  if (replayed) {
    return { transactionId: row.id, status: row.status };
  }

  await takeWithdrawalFunds(deps, txn, {
    ...withdrawal,
    walletId: current.id,
    transactionId: row.id,
  });
  await announceWithdrawalRequest(deps, txn, row.id, withdrawal);

  return { transactionId: row.id, status: row.status };
}

function insertPendingWithdrawal(
  deps: WalletDeps,
  txn: DrizzleTx,
  walletId: Wallet['id'],
  {
    userId,
    amount,
    currency,
    idempotencyKey,
    destinationAddress,
    destinationTag,
    rail,
    settlementNetwork,
    fee,
    destinationWalletId,
  }: PricedWithdrawal,
) {
  return insertIdempotentTransaction(deps, txn, {
    namespace: WITHDRAW_IDEMPOTENCY_NAMESPACE,
    userId,
    walletId,
    rawIdempotencyKey: idempotencyKey,
    amount,
    currency,
    values: {
      walletId,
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
}

async function takeWithdrawalFunds(
  deps: Pick<WalletDeps, 'bonusFundLocks' | 'bonusLifecycle' | 'turnover'>,
  txn: DrizzleTx,
  {
    userId,
    amount,
    currency,
    acknowledgedBonusGrantIds,
    ip,
    userAgent,
    walletId,
    transactionId,
  }: WithdrawalRequest & { walletId: Wallet['id']; transactionId: WalletTransaction['id'] },
) {
  const [debited] = await debitWalletBalance(txn, walletId, currency, amount);
  if (!debited) {
    throw new InsufficientBalanceError(await readWalletBalance(txn, walletId, currency), amount);
  }
  await stampBalanceAfter(txn, transactionId, debited.amount);
  const forfeitContext = {
    actor: { id: userId, isAdmin: false },
    note: `withdrawal ${transactionId}`,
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
}

async function announceWithdrawalRequest(
  deps: Pick<WalletDeps, 'events'>,
  txn: DrizzleTx,
  transactionId: WalletTransaction['id'],
  {
    userId,
    playerId,
    amount,
    currency,
    rail,
    settlementNetwork,
    destinationAddress,
    destinationTag,
    ip,
    userAgent,
  }: PricedWithdrawal,
) {
  await deps.events.emitInTransaction(txn, 'wallet.withdrawal.requested', {
    userId,
    playerId,
    amount,
    currency,
    transactionId,
    rail,
    network: settlementNetwork,
    destinationAddress: destinationAddress ?? null,
    destinationTag: destinationTag ?? null,
    ip: ip ?? null,
    userAgent: userAgent ?? null,
  });
}
