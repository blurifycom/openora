import { getUserId, mapErrors } from '@openora/core/server';
import {
  BonusFundsLockedError,
  BonusForfeitNotAcknowledgedError,
  TurnoverLockedError,
} from '@openora/core/contracts';
import {
  WalletNotFoundError,
  AddressBlockedError,
  InsufficientBalanceError,
  IdempotencyKeyReuseError,
  AmbiguousNetworkError,
  UnsupportedNetworkError,
  WalletReferenceRateUnavailableError,
} from '../../service/shared/shared.errors.js';
import {
  KycRequiredError,
  WithdrawalLockedError,
  WithdrawalHeldError,
  WithdrawalPinRequiredError,
  WithdrawalPinIncorrectError,
  WithdrawalPinLockedError,
  DestinationAddressCoolingDownError,
  DestinationAddressRequiredError,
  WithdrawalDisabledError,
  BelowMinimumWithdrawalError,
  WithdrawalAmountNotAboveFeeError,
  WithdrawalPrecisionError,
} from '../../service/withdrawal/withdrawal.errors.js';
import { DestinationAddressNotWhitelistedError } from '../../service/address-book/address-book.errors.js';
import { getWithdrawalAvailability } from '../../service/withdrawal/get-withdrawal-availability.js';
import { withdraw } from '../../service/withdrawal/withdraw.js';
import { type WalletOs, type WalletGroupDeps } from '../shared.js';

export function withdrawalRouter(os: WalletOs, { wallet }: WalletGroupDeps) {
  return {
    getWithdrawalAvailability: os.getWithdrawalAvailability.handler(({ context }) =>
      getWithdrawalAvailability(wallet, getUserId(context)),
    ),

    withdraw: os.withdraw.handler(({ input, context }) => {
      return mapErrors(
        {
          NOT_FOUND: WalletNotFoundError,
          BAD_REQUEST: [
            InsufficientBalanceError,
            AmbiguousNetworkError,
            UnsupportedNetworkError,
            BelowMinimumWithdrawalError,
            WithdrawalAmountNotAboveFeeError,
            WithdrawalPrecisionError,
          ],
          CONFLICT: [
            WithdrawalLockedError,
            WithdrawalHeldError,
            KycRequiredError,
            IdempotencyKeyReuseError,
            DestinationAddressRequiredError,
            DestinationAddressNotWhitelistedError,
            DestinationAddressCoolingDownError,
            WithdrawalPinRequiredError,
            WithdrawalPinIncorrectError,
            WithdrawalPinLockedError,
            WithdrawalDisabledError,
            BonusFundsLockedError,
            BonusForfeitNotAcknowledgedError,
            TurnoverLockedError,
          ],
          FORBIDDEN: AddressBlockedError,
          SERVICE_UNAVAILABLE: WalletReferenceRateUnavailableError,
        },
        () =>
          withdraw(wallet, {
            userId: getUserId(context),
            amount: input.amount,
            currency: input.currency,
            network: input.network,
            idempotencyKey: input.idempotencyKey,
            destinationAddress: input.destinationAddress,
            destinationTag: input.destinationTag,
            withdrawalPin: input.withdrawalPin,
            acknowledgedBonusGrantIds: input.acknowledgedBonusGrantIds,
            ...context.clientMeta,
          }),
      );
    }),
  };
}
