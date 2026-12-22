import { eq, and } from 'drizzle-orm';
import type { User, PaymentAdapter } from '@openora/core/contracts';
import { withAdvisoryXactLock } from '@openora/core/server';
import type { TransactionResult } from '../../contract/index.js';
import {
  type Wallet,
  wallet,
  walletTransaction,
  type WalletTransaction,
} from '../../schema/index.js';
import { creditAndStampBalance } from '../shared/credit-wallet-balance.js';
import { type WalletDeps, rateLimit, walletLogger } from '../shared/deps.js';
import {
  namespacedIdempotencyKey,
  findByIdempotencyKey,
  assertSameIdempotentRequest,
  insertIdempotentTransaction,
} from '../shared/insert-idempotent-transaction.js';
import { openWallet } from '../shared/open-wallet.js';
import { resolveRail } from '../shared/payment-adapter-for.js';
import { depositCompleted } from './announce-deposit-completed.js';
import { assertDepositAdmitted, assertDepositPlayable } from './assert-deposit-admitted.js';
import { assertDepositable } from './assert-depositable.js';
import { assertWithinRgDepositLimit } from './assert-within-rg-deposit-limit.js';
import { depositSlotKey } from './deposit-hold-reason.js';

const DEPOSIT_IDEMPOTENCY_NAMESPACE = 'deposit';

export async function deposit(
  deps: WalletDeps,
  {
    userId,
    amount,
    currency,
    provider,
    idempotencyKey,
  }: {
    userId: User['id'];
    amount: string;
    currency: string;
    provider?: string;
    idempotencyKey?: string;
  },
): Promise<TransactionResult> {
  await rateLimit(deps, userId);
  await assertDepositable(deps, currency, amount);

  let preResolvedWallet: Wallet | undefined;
  if (idempotencyKey) {
    const found = await findDepositReplay(deps, { userId, idempotencyKey, amount, currency });
    if (found.replay) {
      return found.replay;
    }
    preResolvedWallet = found.walletRecord;
  } else {
    [preResolvedWallet] = await deps.drizzle.db
      .select()
      .from(wallet)
      .where(eq(wallet.userId, userId));
  }
  await assertDepositAdmitted(deps, userId);

  const reservation = await deps.drizzle.db.transaction(async (txn) => {
    let walletRecord = preResolvedWallet;
    if (!walletRecord) {
      [walletRecord] = await txn.select().from(wallet).where(eq(wallet.userId, userId));
    }
    if (!walletRecord) {
      walletRecord = await openWallet(txn, userId, currency);
    }
    const holder = walletRecord;
    return withAdvisoryXactLock(txn, depositSlotKey(userId), async () => {
      const namespacedKey = idempotencyKey
        ? namespacedIdempotencyKey(DEPOSIT_IDEMPOTENCY_NAMESPACE, idempotencyKey)
        : undefined;
      const existing = namespacedKey
        ? await findByIdempotencyKey(txn, holder.id, namespacedKey)
        : undefined;
      if (existing) {
        assertSameIdempotentRequest(existing, amount, currency);
        return { walletRecord: holder, row: existing, replay: true };
      }

      await assertDepositPlayable(deps, userId, txn);
      await assertWithinRgDepositLimit(deps, txn, userId, amount, currency);

      const { row } = await insertIdempotentTransaction(deps, txn, {
        namespace: DEPOSIT_IDEMPOTENCY_NAMESPACE,
        userId,
        walletId: holder.id,
        rawIdempotencyKey: idempotencyKey,
        amount,
        currency,
        values: {
          walletId: holder.id,
          type: 'deposit',
          amount,
          currency,
          status: 'pending',
          direction: 'credit',
          rail: resolveRail(deps, currency),
          providerName: provider,
        },
      });
      return { walletRecord: holder, row, replay: false };
    });
  });

  if (reservation.replay) {
    return { transactionId: reservation.row.id, status: reservation.row.status };
  }

  let psp: Awaited<ReturnType<PaymentAdapter['processDeposit']>>;
  try {
    psp = await deps.payment.processDeposit(amount, currency, { userId, provider });
  } catch (err) {
    await releaseDepositReservation(deps, reservation.row.id);
    throw err;
  }

  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);
  const { transactionId } = await deps.drizzle.db.transaction(async (txn) => {
    const [settled] = await txn
      .update(walletTransaction)
      .set({ status: 'completed', providerRefId: psp.externalId })
      .where(
        and(eq(walletTransaction.id, reservation.row.id), eq(walletTransaction.status, 'pending')),
      )
      .returning();
    if (!settled) {
      return { transactionId: reservation.row.id };
    }
    await creditAndStampBalance(txn, settled.id, reservation.walletRecord.id, currency, amount);
    await depositCompleted(deps, txn, {
      userId,
      playerId,
      amount,
      currency,
      transactionId: settled.id,
    });
    return { transactionId: settled.id };
  });

  return { transactionId, status: 'completed' };
}

async function releaseDepositReservation(
  deps: WalletDeps,
  transactionId: WalletTransaction['id'],
): Promise<void> {
  try {
    await deps.drizzle.db
      .update(walletTransaction)
      .set({ status: 'failed' })
      .where(and(eq(walletTransaction.id, transactionId), eq(walletTransaction.status, 'pending')));
  } catch (err) {
    walletLogger.error({ err, transactionId }, 'deposit reservation release failed');
  }
}

async function findDepositReplay(
  deps: WalletDeps,
  {
    userId,
    idempotencyKey,
    amount,
    currency,
  }: {
    userId: User['id'];
    idempotencyKey: string;
    amount: string;
    currency: string;
  },
): Promise<{ walletRecord: Wallet | undefined; replay: TransactionResult | undefined }> {
  const [walletRecord] = await deps.drizzle.db
    .select()
    .from(wallet)
    .where(eq(wallet.userId, userId));
  if (!walletRecord) {
    return { walletRecord: undefined, replay: undefined };
  }
  const existing = await findByIdempotencyKey(
    deps.drizzle.db,
    walletRecord.id,
    namespacedIdempotencyKey(DEPOSIT_IDEMPOTENCY_NAMESPACE, idempotencyKey),
  );
  if (!existing) {
    return { walletRecord, replay: undefined };
  }
  assertSameIdempotentRequest(existing, amount, currency);
  return { walletRecord, replay: { transactionId: existing.id, status: existing.status } };
}
