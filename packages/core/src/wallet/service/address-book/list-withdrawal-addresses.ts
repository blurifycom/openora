import { and, eq, desc } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import type { WithdrawalAddress } from '../../contract/index.js';
import { type WalletWithdrawalAddressRow, walletWithdrawalAddress } from '../../schema/index.js';
import type { WalletDeps } from '../shared/deps.js';
import { withdrawalAddressWaitMs } from '../withdrawal/assert-destination-address-matured.js';

export function toWithdrawalAddressDto(
  row: WalletWithdrawalAddressRow,
  waitMs: number,
): WithdrawalAddress {
  return {
    id: row.id,
    label: row.label,
    currency: row.currency,
    network: row.network,
    address: row.address,
    destinationTag: row.destinationTag,
    createdAt: row.createdAt.toISOString(),
    usableFrom: new Date(row.createdAt.getTime() + waitMs).toISOString(),
  };
}

export async function listWithdrawalAddresses(
  deps: WalletDeps,
  userId: Uuid,
  currency?: string,
): Promise<WithdrawalAddress[]> {
  const rows = await deps.drizzle.db
    .select()
    .from(walletWithdrawalAddress)
    .where(
      and(
        eq(walletWithdrawalAddress.userId, userId),
        currency === undefined ? undefined : eq(walletWithdrawalAddress.currency, currency),
      ),
    )
    .orderBy(desc(walletWithdrawalAddress.createdAt));
  const waitMs = withdrawalAddressWaitMs(deps);
  return rows.map((row) => toWithdrawalAddressDto(row, waitMs));
}
