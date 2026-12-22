import { makeNotFoundError, makeConflictError } from '@openora/core/server';

export const WalletAssetNotFoundError = makeNotFoundError('WalletAsset');

export const WalletAssetAlreadyExistsError = makeConflictError(
  'WalletAssetAlreadyExistsError',
  'An asset is already configured for this currency and network',
);

export const WalletAssetUnsupportedError = makeConflictError(
  'WalletAssetUnsupportedError',
  'The bound payment adapter cannot serve this currency and network',
);

export const WalletAssetInUseError = makeConflictError(
  'WalletAssetInUseError',
  'Players still hold a balance in this currency',
  { code: 'WALLET_ASSET_BALANCE_HELD' },
);

export const WalletAssetHasIssuedAddressesError = makeConflictError(
  'WalletAssetHasIssuedAddressesError',
  'A deposit address was already issued for this currency and network',
  { code: 'WALLET_ASSET_ADDRESS_ISSUED' },
);

export const WalletAssetHasInFlightTransactionsError = makeConflictError(
  'WalletAssetHasInFlightTransactionsError',
  'A pending, on-hold or processing transaction exists for this currency and network',
  { code: 'WALLET_ASSET_TRANSACTION_IN_FLIGHT' },
);
