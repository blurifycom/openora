import type { WalletDepositAddress } from '../../schema/index.js';
import type { DepositEvent } from '../deposit/deposit.types.js';

export function isAddressCurrencyMismatch(
  event: Pick<DepositEvent, 'network' | 'currency'>,
  depositAddress: Pick<WalletDepositAddress, 'currency'>,
) {
  return (
    event.network === undefined &&
    event.currency.toUpperCase() !== depositAddress.currency.toUpperCase()
  );
}
