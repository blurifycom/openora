import { and, eq, isNull } from 'drizzle-orm';
import type { User, ClientMeta } from '@openora/core/contracts';
import { type WalletDepositAddress, walletDepositAddress } from '../../schema/index.js';
import { assertDepositAdmitted } from '../deposit/assert-deposit-admitted.js';
import { assertDepositable } from '../deposit/assert-depositable.js';
import { DepositAddressUnsupportedError } from '../deposit/deposit.errors.js';
import type { DepositAddressResult } from '../deposit/deposit.types.js';
import { assertAddressNotBlocked } from '../shared/assert-address-not-blocked.js';
import type { WalletDeps } from '../shared/deps.js';
import { paymentAdapterFor } from '../shared/payment-adapter-for.js';

function toDepositAddressResult(row: WalletDepositAddress): DepositAddressResult {
  return {
    address: row.address,
    currency: row.currency,
    ...(row.network === null ? {} : { network: row.network }),
    ...(row.tag === null ? {} : { tag: row.tag }),
  };
}

export async function getOrCreateDepositAddress(
  deps: WalletDeps,
  {
    userId,
    currency,
    network,
    meta,
  }: {
    userId: User['id'];
    currency: string;
    network: string | undefined;
    meta: Pick<ClientMeta, 'ip'>;
  },
): Promise<DepositAddressResult> {
  await assertAddressNotBlocked(deps, meta.ip);
  await assertDepositAdmitted(deps, userId);
  await assertDepositable(deps, { currency, network });

  const existing = await findDepositAddress(deps, userId, currency, network);
  if (existing) {
    return toDepositAddressResult(existing);
  }
  const { providerName, adapter } = await paymentAdapterFor(deps, currency, network ?? null);
  if (!adapter.issueDepositAddress) {
    throw new DepositAddressUnsupportedError();
  }
  const issued = await adapter.issueDepositAddress(userId, currency, network);

  const [row] = await deps.drizzle.db.transaction(async (txn) => {
    await assertDepositable(deps, { currency, network }, txn);
    return txn
      .insert(walletDepositAddress)
      .values({
        userId,
        currency,
        network: network ?? null,
        address: issued.address,
        tag: issued.tag ?? null,
        providerName,
      })
      .onConflictDoNothing()
      .returning();
  });
  if (row) {
    return toDepositAddressResult(row);
  }
  const winner = await findDepositAddress(deps, userId, currency, network);
  if (!winner) {
    throw new Error(
      `wallet deposit address: idempotency conflict but no row found (userId=${userId}, currency=${currency}, network=${network ?? 'none'})`,
    );
  }
  return toDepositAddressResult(winner);
}

async function findDepositAddress(
  deps: WalletDeps,
  userId: User['id'],
  currency: string,
  network?: string,
) {
  const [row] = await deps.drizzle.db
    .select()
    .from(walletDepositAddress)
    .where(
      and(
        eq(walletDepositAddress.userId, userId),
        eq(walletDepositAddress.currency, currency),
        network === undefined
          ? isNull(walletDepositAddress.network)
          : eq(walletDepositAddress.network, network),
      ),
    );
  return row;
}
