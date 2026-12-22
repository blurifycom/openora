import type { DrizzleTx } from '@openora/core/server';
import type { WalletDepositAddress } from '../../schema/index.js';
import type { DepositAddressTarget, DepositEvent } from '../deposit/deposit.types.js';
import type { WalletDeps } from '../shared/deps.js';
import { depositAddressRows } from './deposit-address-owner.js';

export function soleNetworkForCurrency(
  rows: readonly Pick<WalletDepositAddress, 'currency' | 'network'>[],
  currency: string,
) {
  const sameCurrency = rows.filter((row) => row.currency.toUpperCase() === currency.toUpperCase());
  return sameCurrency.length === 1 ? (sameCurrency[0]?.network ?? undefined) : undefined;
}

export async function reportedNetwork(
  deps: WalletDeps,
  event: DepositAddressTarget & Pick<DepositEvent, 'currency'>,
  db: DrizzleTx,
) {
  return (
    event.network ??
    soleNetworkForCurrency(await depositAddressRows(deps, event, db), event.currency) ??
    null
  );
}
