import { implement } from '@orpc/server';
import { mapErrors, type AdminGuard, type OssContext } from '@openora/core/server';
import { walletContract } from '../contract/index.js';
import type { WalletService } from '../service/wallet.service.js';
import {
  WalletAssetAlreadyExistsError,
  WalletAssetChangedError,
  WalletAssetHasInFlightTransactionsError,
  WalletAssetHasIssuedAddressesError,
  WalletAssetInUseError,
  WalletAssetMismatchError,
  WalletAssetNotFoundError,
  WalletAssetProviderUnavailableError,
  WalletAssetUnknownProviderError,
  WalletAssetUnsupportedError,
} from '../service/wallet-asset.service.js';

export function createWalletAssetsRouter(wallet: WalletService, adminGuard: AdminGuard) {
  const os = implement(walletContract).$context<OssContext>();

  return {
    list: os.assets.list.handler(async ({ context }) => {
      await adminGuard.assert(context, 'wallet-asset', 'view');
      return wallet.listWalletAssets();
    }),

    create: os.assets.create.handler(async ({ input, context }) => {
      const {
        userId: adminId,
        ip,
        userAgent,
      } = await adminGuard.assert(context, 'wallet-asset', 'create');
      return mapErrors(
        {
          CONFLICT: [
            WalletAssetAlreadyExistsError,
            WalletAssetUnsupportedError,
            WalletAssetUnknownProviderError,
            WalletAssetMismatchError,
            WalletAssetHasInFlightTransactionsError,
          ],
          SERVICE_UNAVAILABLE: WalletAssetProviderUnavailableError,
        },
        () => wallet.createWalletAsset(adminId, input, { ip, userAgent }),
      );
    }),

    update: os.assets.update.handler(async ({ input, context }) => {
      const {
        userId: adminId,
        ip,
        userAgent,
      } = await adminGuard.assert(context, 'wallet-asset', 'update');
      return mapErrors(
        {
          NOT_FOUND: WalletAssetNotFoundError,
          CONFLICT: [
            WalletAssetUnsupportedError,
            WalletAssetMismatchError,
            WalletAssetChangedError,
            WalletAssetHasInFlightTransactionsError,
          ],
          SERVICE_UNAVAILABLE: WalletAssetProviderUnavailableError,
        },
        () => wallet.updateWalletAsset(adminId, input, { ip, userAgent }),
      );
    }),

    delete: os.assets.delete.handler(async ({ input, context }) => {
      const {
        userId: adminId,
        ip,
        userAgent,
      } = await adminGuard.assert(context, 'wallet-asset', 'delete');
      return mapErrors(
        {
          CONFLICT: [
            WalletAssetInUseError,
            WalletAssetHasIssuedAddressesError,
            WalletAssetHasInFlightTransactionsError,
          ],
        },
        () => wallet.deleteWalletAsset(adminId, input.currency, input.network, { ip, userAgent }),
      );
    }),
  };
}
