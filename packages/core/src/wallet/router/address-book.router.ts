import { getUserId, mapErrors } from '@openora/core/server';
import {
  WithdrawalAddressAlreadyExistsError,
  WithdrawalAddressLimitReachedError,
} from '../service/address-book/address-book.errors.js';
import { listWithdrawalAddresses } from '../service/address-book/list-withdrawal-addresses.js';
import { createWithdrawalAddress } from '../service/address-book/create-withdrawal-address.js';
import { deleteWithdrawalAddress } from '../service/address-book/delete-withdrawal-address.js';
import { type WalletOs, type WalletGroupDeps } from './shared.js';

export function addressBookRouter(os: WalletOs, { wallet, withdrawalSecurity }: WalletGroupDeps) {
  return {
    withdrawalAddresses: {
      list: os.withdrawalAddresses.list.handler(({ input, context }) =>
        listWithdrawalAddresses(wallet, getUserId(context), input.currency),
      ),

      create: os.withdrawalAddresses.create.handler(async ({ input, context }) => {
        const userId = getUserId(context);
        const { currentPassword, totpCode, ...address } = input;
        await withdrawalSecurity.assertReauthentication({
          userId,
          headers: context.request.headers,
          currentPassword,
          totpCode,
          meta: context.clientMeta,
        });
        return mapErrors(
          {
            CONFLICT: [WithdrawalAddressAlreadyExistsError, WithdrawalAddressLimitReachedError],
          },
          () => createWithdrawalAddress(wallet, userId, address, context.clientMeta),
        );
      }),

      delete: os.withdrawalAddresses.delete.handler(({ input, context }) =>
        deleteWithdrawalAddress(wallet, getUserId(context), input.id, context.clientMeta),
      ),
    },
  };
}
