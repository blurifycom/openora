import { ORPCError } from '@orpc/server';
import { getUserId, mapErrors, type OssContext } from '@openora/core/server';
import {
  DEFAULT_PAYMENT_PROVIDER,
  RgLimitExceededError,
  DepositRefusedError,
  LedgerProjectionStaleError,
  type PaymentWebhookEvent,
} from '@openora/core/contracts';
import {
  AddressBlockedError,
  IdempotencyKeyReuseError,
  UnsupportedNetworkError,
  WalletReferenceRateUnavailableError,
} from '../service/shared/shared.errors.js';
import {
  DepositAddressUnsupportedError,
  DepositDisabledError,
  BelowMinimumDepositError,
} from '../service/deposit/deposit.errors.js';
import { deposit } from '../service/deposit/deposit.js';
import { getOrCreateDepositAddress } from '../service/deposit-address/get-or-create-deposit-address.js';
import { creditDepositByAddress } from '../service/deposit-address/credit-deposit-by-address.js';
import { recordDepositStatus } from '../service/deposit-address/record-deposit-status.js';
import { reconcileWithdrawalStatus } from '../service/withdrawal-approval/reconcile-withdrawal-status.js';
import { throttleWebhook, type WalletOs, type WalletGroupDeps } from './shared.js';

type PaymentWebhookDispatch = Pick<WalletGroupDeps, 'wallet' | 'paymentProviders'> & {
  providerName: string;
  context: OssContext;
};

async function dispatchWebhook({
  wallet,
  paymentProviders,
  providerName,
  context,
}: PaymentWebhookDispatch): Promise<{ ok: true }> {
  const { rawBody } = context;
  const { headers } = context.request;
  const provider = paymentProviders.get(providerName);
  if (
    rawBody === undefined ||
    !provider ||
    !(await provider.webhookVerifier.verify(rawBody, headers))
  ) {
    throw new ORPCError('UNAUTHORIZED', { message: 'Invalid payment webhook signature' });
  }
  const event: PaymentWebhookEvent | null | undefined = provider.adapter.parseWebhook?.(
    rawBody,
    headers,
  );
  if (event) {
    if (event.kind === 'deposit') {
      await creditDepositByAddress(wallet, event, providerName);
    } else if (event.kind === 'deposit_status') {
      await recordDepositStatus(wallet, event, providerName);
    } else {
      await reconcileWithdrawalStatus(wallet, event, providerName);
    }
  }
  return { ok: true as const };
}

export function depositRouter(
  os: WalletOs,
  { wallet, paymentProviders, limiter }: WalletGroupDeps,
) {
  return {
    deposit: os.deposit.handler(({ input, context }) =>
      mapErrors(
        {
          BAD_REQUEST: [UnsupportedNetworkError, BelowMinimumDepositError, DepositDisabledError],
          CONFLICT: [IdempotencyKeyReuseError, RgLimitExceededError],
          FORBIDDEN: DepositRefusedError,
          SERVICE_UNAVAILABLE: [WalletReferenceRateUnavailableError, LedgerProjectionStaleError],
        },
        () =>
          deposit(wallet, {
            userId: getUserId(context),
            amount: input.amount,
            currency: input.currency,
            provider: input.provider,
            idempotencyKey: input.idempotencyKey,
          }),
      ),
    ),

    deposits: {
      getAddress: os.deposits.getAddress.handler(({ input, context }) =>
        mapErrors(
          {
            BAD_REQUEST: [UnsupportedNetworkError, DepositDisabledError],
            CONFLICT: DepositAddressUnsupportedError,
            FORBIDDEN: [DepositRefusedError, AddressBlockedError],
          },
          () =>
            getOrCreateDepositAddress(wallet, {
              userId: getUserId(context),
              currency: input.currency,
              network: input.network,
              meta: context.clientMeta,
            }),
        ),
      ),
    },

    webhook: os.webhook.handler(async ({ context }) => {
      await throttleWebhook(limiter, context);
      return dispatchWebhook({
        wallet,
        paymentProviders,
        providerName: DEFAULT_PAYMENT_PROVIDER,
        context,
      });
    }),

    webhookForProvider: os.webhookForProvider.handler(async ({ input, context }) => {
      await throttleWebhook(limiter, context);
      return dispatchWebhook({ wallet, paymentProviders, providerName: input.provider, context });
    }),
  };
}
