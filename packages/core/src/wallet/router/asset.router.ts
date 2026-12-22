import { type AdminGuard, requireAdmin, mapErrors } from '@openora/core/server';
import { WalletAssetUnknownProviderError } from '../service/shared/shared.errors.js';
import {
  WalletAssetNotFoundError,
  WalletAssetAlreadyExistsError,
  WalletAssetUnsupportedError,
  WalletAssetInUseError,
  WalletAssetHasIssuedAddressesError,
  WalletAssetHasInFlightTransactionsError,
} from '../service/asset/asset.errors.js';
import { listEnabledWalletAssets, listWalletAssets } from '../service/asset/list-wallet-assets.js';
import { createWalletAsset } from '../service/asset/create-wallet-asset.js';
import { updateWalletAsset } from '../service/asset/update-wallet-asset.js';
import { deleteWalletAsset } from '../service/asset/delete-wallet-asset.js';
import { type WalletOs, type WalletGroupDeps } from './shared.js';

export function assetRouter(os: WalletOs, { wallet }: WalletGroupDeps, adminGuard: AdminGuard) {
  return {
    listAssets: os.listAssets.handler(() => listEnabledWalletAssets(wallet)),

    assets: {
      list: os.assets.list
        .use(requireAdmin(adminGuard, 'wallet-asset', 'view'))
        .handler(async () => {
          return listWalletAssets(wallet);
        }),

      create: os.assets.create
        .use(requireAdmin(adminGuard, 'wallet-asset', 'create'))
        .handler(async ({ input, context }) => {
          const { userId: adminId, ip, userAgent } = context.admin;
          return mapErrors(
            {
              CONFLICT: [
                WalletAssetAlreadyExistsError,
                WalletAssetUnsupportedError,
                WalletAssetUnknownProviderError,
              ],
            },
            () => createWalletAsset(wallet, adminId, input, { ip, userAgent }),
          );
        }),

      update: os.assets.update
        .use(requireAdmin(adminGuard, 'wallet-asset', 'update'))
        .handler(async ({ input, context }) => {
          const { userId: adminId, ip, userAgent } = context.admin;
          return mapErrors(
            {
              NOT_FOUND: WalletAssetNotFoundError,
              CONFLICT: WalletAssetUnsupportedError,
            },
            () => updateWalletAsset(wallet, adminId, input, { ip, userAgent }),
          );
        }),

      delete: os.assets.delete
        .use(requireAdmin(adminGuard, 'wallet-asset', 'delete'))
        .handler(async ({ input, context }) => {
          const { userId: adminId, ip, userAgent } = context.admin;
          return mapErrors(
            {
              CONFLICT: [
                WalletAssetInUseError,
                WalletAssetHasIssuedAddressesError,
                WalletAssetHasInFlightTransactionsError,
              ],
            },
            () =>
              deleteWalletAsset(wallet, {
                adminId,
                currency: input.currency,
                network: input.network,
                meta: { ip, userAgent },
              }),
          );
        }),
    },
  };
}
