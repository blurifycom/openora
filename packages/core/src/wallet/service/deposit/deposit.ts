import { eq, and } from 'drizzle-orm';
import { DEFAULT_PAYMENT_PROVIDER, type User } from '@openora/core/contracts';
import { type DrizzleService, type DrizzleTx, withAdvisoryXactLock } from '@openora/core/server';
import type { TransactionResult } from '../../contract/index.js';
import {
  type Wallet,
  wallet,
  walletTransaction,
  type WalletTransaction,
} from '../../schema/index.js';
import { type WalletDeps, rateLimit, walletLogger } from '../shared/deps.js';
import {
  namespacedIdempotencyKey,
  findByIdempotencyKey,
  assertSameIdempotentRequest,
  insertIdempotentTransaction,
} from '../shared/insert-idempotent-transaction.js';
import { openWallet } from '../shared/open-wallet.js';
import { resolveRail } from '../shared/payment-adapter-for.js';
import { assertDepositAdmitted, assertDepositPlayable } from './assert-deposit-admitted.js';
import { assertDepositable } from './assert-depositable.js';
import { assertWithinRgDepositLimit } from './assert-within-rg-deposit-limit.js';
import { depositSlotKey } from './deposit-hold-reason.js';
import { settleCharge } from './settle-charge.js';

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
  await assertDepositable(deps, { currency, amount });

  const known = await walletOf(deps.drizzle.db, userId);
  const committed =
    known && idempotencyKey
      ? await findDepositReplay(deps, known.id, { idempotencyKey, amount, currency })
      : null;
  if (committed) {
    return committed;
  }
  await assertDepositAdmitted(deps, userId);

  const reservation = await reserveDeposit(deps, known, {
    userId,
    amount,
    currency,
    idempotencyKey,
  });
  if (reservation.replay) {
    return { transactionId: reservation.row.id, status: reservation.row.status };
  }

  const psp = await chargeOrRelease(deps, reservation.row.id, {
    amount,
    currency,
    userId,
    provider,
  });

  return settleCharge(deps, reservation.row, {
    userId,
    amount,
    currency,
    externalId: psp.externalId,
    providerStatus: psp.status,
  });
}

async function reserveDeposit(
  deps: WalletDeps,
  known: Wallet | undefined,
  {
    userId,
    amount,
    currency,
    idempotencyKey,
  }: {
    userId: User['id'];
    amount: string;
    currency: string;
    idempotencyKey: string | undefined;
  },
): Promise<{ row: WalletTransaction; replay: boolean }> {
  return deps.drizzle.db.transaction(async (txn) => {
    const holder =
      known ?? (await walletOf(txn, userId)) ?? (await openWallet(txn, userId, currency));
    return withAdvisoryXactLock(txn, depositSlotKey(userId), async () => {
      const namespacedKey = idempotencyKey
        ? namespacedIdempotencyKey(DEPOSIT_IDEMPOTENCY_NAMESPACE, idempotencyKey)
        : undefined;
      const existing = namespacedKey
        ? await findByIdempotencyKey(txn, holder.id, namespacedKey)
        : undefined;
      if (existing) {
        assertSameIdempotentRequest(existing, amount, currency);
        return { row: existing, replay: true };
      }

      await assertDepositPlayable(deps, userId, txn);
      await assertWithinRgDepositLimit(deps, txn, { userId, amount, currency });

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
          providerName: DEFAULT_PAYMENT_PROVIDER,
        },
      });
      return { row, replay: false };
    });
  });
}

async function chargeOrRelease(
  deps: Pick<WalletDeps, 'drizzle' | 'payment'>,
  reservationId: WalletTransaction['id'],
  {
    amount,
    currency,
    userId,
    provider,
  }: { amount: string; currency: string; userId: User['id']; provider: string | undefined },
) {
  try {
    return await deps.payment.processDeposit(amount, currency, { userId, provider });
  } catch (err) {
    await releaseDepositReservation(deps, reservationId);
    throw err;
  }
}

async function releaseDepositReservation(
  deps: Pick<WalletDeps, 'drizzle'>,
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

async function walletOf(
  db: DrizzleService['db'] | DrizzleTx,
  userId: User['id'],
): Promise<Wallet | undefined> {
  const [walletRecord] = await db.select().from(wallet).where(eq(wallet.userId, userId));
  return walletRecord;
}

async function findDepositReplay(
  deps: Pick<WalletDeps, 'drizzle'>,
  walletId: Wallet['id'],
  {
    idempotencyKey,
    amount,
    currency,
  }: { idempotencyKey: string; amount: string; currency: string },
): Promise<TransactionResult | null> {
  const existing = await findByIdempotencyKey(
    deps.drizzle.db,
    walletId,
    namespacedIdempotencyKey(DEPOSIT_IDEMPOTENCY_NAMESPACE, idempotencyKey),
  );
  if (!existing) {
    return null;
  }
  assertSameIdempotentRequest(existing, amount, currency);
  return { transactionId: existing.id, status: existing.status };
}
