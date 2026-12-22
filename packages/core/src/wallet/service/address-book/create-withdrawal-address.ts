import { count, eq } from 'drizzle-orm';
import type { Uuid, ClientMeta } from '@openora/core/contracts';
import { withAdvisoryXactLock } from '@openora/core/server';
import type { CreateWithdrawalAddressInput, WithdrawalAddress } from '../../contract/index.js';
import { walletWithdrawalAddress } from '../../schema/index.js';
import { type WalletDeps, rateLimit, walletLogger } from '../shared/deps.js';
import { withdrawalAddressWaitMs } from '../withdrawal/assert-destination-address-matured.js';
import {
  WithdrawalAddressLimitReachedError,
  WithdrawalAddressAlreadyExistsError,
} from './address-book.errors.js';
import { toWithdrawalAddressDto } from './list-withdrawal-addresses.js';
import { whitelistWithdrawalAddress } from './require-whitelisted-wallet-id.js';

const WITHDRAWAL_ADDRESS_LIMIT = 50;

export async function createWithdrawalAddress(
  deps: WalletDeps,
  userId: Uuid,
  input: CreateWithdrawalAddressInput,
  meta?: Partial<ClientMeta>,
): Promise<WithdrawalAddress> {
  await rateLimit(deps, userId);

  const reserved = await deps.drizzle.db.transaction((txn) =>
    withAdvisoryXactLock(txn, `withdrawal-address-cap:${userId}`, async () => {
      const [existing] = await txn
        .select({ total: count() })
        .from(walletWithdrawalAddress)
        .where(eq(walletWithdrawalAddress.userId, userId));
      if ((existing?.total ?? 0) >= WITHDRAWAL_ADDRESS_LIMIT) {
        throw new WithdrawalAddressLimitReachedError(WITHDRAWAL_ADDRESS_LIMIT);
      }

      const [inserted] = await txn
        .insert(walletWithdrawalAddress)
        .values({ userId, ...input })
        .onConflictDoNothing()
        .returning();
      if (!inserted) {
        throw new WithdrawalAddressAlreadyExistsError();
      }
      return inserted;
    }),
  );

  const whitelisted = await whitelistOrRelease(deps, userId, input, reserved.id);

  const [updated] = Object.keys(whitelisted).length
    ? await deps.drizzle.db
        .update(walletWithdrawalAddress)
        .set(whitelisted)
        .where(eq(walletWithdrawalAddress.id, reserved.id))
        .returning()
    : [];
  const row = updated ?? reserved;

  await deps.audit.record({
    actorId: userId,
    actorType: 'player',
    action: 'wallet.withdrawal_address.created',
    resourceType: 'wallet_withdrawal_address',
    resourceId: row.id,
    after: { label: row.label, currency: row.currency, network: row.network },
    ...meta,
  });
  try {
    await deps.mailDispatch?.toUser({
      userId,
      template: {
        key: 'withdrawalAddressAdded',
        data: {
          address: row.address,
          network: row.network,
          occurredAt: row.createdAt.toISOString(),
        },
      },
      idempotencyKey: `withdrawal-address-added:${row.id}`,
    });
  } catch (err) {
    walletLogger.error(
      { err, withdrawalAddressId: row.id },
      'new withdrawal address notice failed',
    );
  }
  return toWithdrawalAddressDto(row, withdrawalAddressWaitMs(deps));
}

async function whitelistOrRelease(
  deps: WalletDeps,
  userId: Uuid,
  input: CreateWithdrawalAddressInput,
  reservedId: WithdrawalAddress['id'],
) {
  try {
    return await whitelistWithdrawalAddress(deps, userId, input);
  } catch (err) {
    await releaseWithdrawalAddressSlot(deps, reservedId);
    throw err;
  }
}

async function releaseWithdrawalAddressSlot(
  deps: WalletDeps,
  id: WithdrawalAddress['id'],
): Promise<void> {
  try {
    await deps.drizzle.db.delete(walletWithdrawalAddress).where(eq(walletWithdrawalAddress.id, id));
  } catch (err) {
    walletLogger.error({ err, withdrawalAddressId: id }, 'withdrawal address slot release failed');
  }
}
