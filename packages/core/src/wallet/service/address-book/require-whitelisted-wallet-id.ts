import { and, eq, isNull } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import type { CreateWithdrawalAddressInput } from '../../contract/index.js';
import { walletWithdrawalAddress } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';
import { providerNameFor } from '../shared/payment-adapter-for.js';
import { DestinationAddressNotWhitelistedError } from './address-book.errors.js';

export async function requireWhitelistedWalletId(
  deps: Pick<WalletDeps, 'drizzle' | 'payment' | 'paymentProviders'>,
  {
    userId,
    currency,
    network,
    destinationAddress,
    destinationTag,
  }: {
    userId: Uuid;
    currency: string;
    network: string | null;
    destinationAddress: string | undefined;
    destinationTag: string | undefined;
  },
): Promise<string | null> {
  if (!deps.payment.whitelistWithdrawalAddress || !destinationAddress) {
    return null;
  }
  const walletId = await whitelistedWalletId(deps, {
    userId,
    currency,
    network,
    address: destinationAddress,
    destinationTag,
  });
  if (!walletId) {
    throw new DestinationAddressNotWhitelistedError();
  }
  return walletId;
}

async function whitelistedWalletId(
  deps: Pick<WalletDeps, 'drizzle' | 'payment' | 'paymentProviders'>,
  {
    userId,
    currency,
    network,
    address,
    destinationTag,
  }: {
    userId: Uuid;
    currency: string;
    network: string | null;
    address: string | null | undefined;
    destinationTag: string | null | undefined;
  },
): Promise<string | null> {
  if (!deps.payment.whitelistWithdrawalAddress || !address) {
    return null;
  }
  const providerName = await providerNameFor(deps, currency, network);
  const [row] = await deps.drizzle.db
    .select({
      id: walletWithdrawalAddress.id,
      network: walletWithdrawalAddress.network,
      destinationTag: walletWithdrawalAddress.destinationTag,
      providerName: walletWithdrawalAddress.providerName,
      providerWalletId: walletWithdrawalAddress.providerWalletId,
    })
    .from(walletWithdrawalAddress)
    .where(
      and(
        eq(walletWithdrawalAddress.userId, userId),
        eq(walletWithdrawalAddress.currency, currency),
        eq(walletWithdrawalAddress.address, address),
        destinationTag
          ? eq(walletWithdrawalAddress.destinationTag, destinationTag)
          : isNull(walletWithdrawalAddress.destinationTag),
        ...(network ? [eq(walletWithdrawalAddress.network, network)] : []),
      ),
    )
    .limit(1);
  if (!row) {
    return null;
  }
  if (row.providerWalletId && row.providerName === providerName) {
    return row.providerWalletId;
  }
  const { providerWalletId } = await deps.payment.whitelistWithdrawalAddress({
    userId,
    currency,
    network: row.network,
    address,
    ...(row.destinationTag ? { destinationTag: row.destinationTag } : {}),
  });
  await deps.drizzle.db
    .update(walletWithdrawalAddress)
    .set({ providerName, providerWalletId })
    .where(eq(walletWithdrawalAddress.id, row.id));
  return providerWalletId;
}

export async function whitelistWithdrawalAddress(
  deps: WalletDeps,
  userId: Uuid,
  input: CreateWithdrawalAddressInput,
): Promise<{ providerName: string; providerWalletId: string } | Record<string, never>> {
  if (!deps.payment.whitelistWithdrawalAddress) {
    return {};
  }
  const { providerWalletId } = await deps.payment.whitelistWithdrawalAddress({
    userId,
    currency: input.currency,
    network: input.network,
    address: input.address,
    ...(input.destinationTag ? { destinationTag: input.destinationTag } : {}),
  });
  return {
    providerName: await providerNameFor(deps, input.currency, input.network),
    providerWalletId,
  };
}
