import { ORPCError } from '@orpc/server';
import { createLogger, getUserId, mapErrors } from '@openora/core/server';
import {
  RgLimitExceededError,
  OnRampRefusedError,
  DepositRefusedError,
  OnRampVendorUnavailableError,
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
} from '../service/deposit/deposit.errors.js';
import {
  OnRampGeoBlockedError,
  OnRampOrderNotFoundError,
  OnRampRestrictedError,
  OnRampUnavailableError,
} from '../service/on-ramp/on-ramp.errors.js';
import { getOnRampOptions } from '../service/on-ramp/get-on-ramp-options.js';
import { quoteOnRamp } from '../service/on-ramp/quote-on-ramp.js';
import { checkoutOnRamp } from '../service/on-ramp/checkout-on-ramp.js';
import { getOnRampOrder } from '../service/on-ramp/get-on-ramp-order.js';
import { recordOnRampWebhook } from '../service/on-ramp/record-on-ramp-webhook.js';
import { throttleWebhook, type WalletOs, type WalletGroupDeps } from './shared.js';

const logger = createLogger('wallet-router');

const ON_RAMP_REFUSALS = {
  FORBIDDEN: [
    OnRampRestrictedError,
    OnRampGeoBlockedError,
    DepositRefusedError,
    AddressBlockedError,
  ],
  CONFLICT: [
    OnRampUnavailableError,
    OnRampVendorUnavailableError,
    RgLimitExceededError,
    DepositAddressUnsupportedError,
    IdempotencyKeyReuseError,
  ],
  SERVICE_UNAVAILABLE: WalletReferenceRateUnavailableError,
  BAD_REQUEST: [OnRampRefusedError, UnsupportedNetworkError, DepositDisabledError],
};

type OnRampWebhookDeps = Pick<WalletGroupDeps, 'onRamp' | 'onRampWebhook' | 'limiter'>;

function onRampWebhookHandler(os: WalletOs, { onRamp, onRampWebhook, limiter }: OnRampWebhookDeps) {
  return os.onRamp.webhook.handler(async ({ context }) => {
    await throttleWebhook(limiter, context);
    const rawBody = context.rawBody;
    const verified =
      onRampWebhook !== undefined &&
      rawBody !== undefined &&
      (await Promise.resolve()
        .then(() => onRampWebhook.verify(rawBody, context.request.headers))
        .catch((err: unknown) => {
          logger.warn({ err }, 'on-ramp webhook verifier threw - rejected');
          return false;
        }));
    if (!onRamp || !onRampWebhook || !verified) {
      throw new ORPCError('UNAUTHORIZED', { message: 'Invalid on-ramp webhook signature' });
    }
    const event = onRampWebhook.parse(rawBody, context.request.headers);
    if (event) {
      await recordOnRampWebhook(onRamp, event);
    }
    return { ok: true as const };
  });
}

export function onRampRouter(os: WalletOs, { onRamp, onRampWebhook, limiter }: WalletGroupDeps) {
  const requireOnRamp = () => {
    if (!onRamp) {
      throw new OnRampUnavailableError();
    }
    return onRamp;
  };

  return {
    onRamp: {
      options: os.onRamp.options.handler(({ context }) =>
        mapErrors(ON_RAMP_REFUSALS, () =>
          getOnRampOptions(requireOnRamp(), getUserId(context), context.clientMeta),
        ),
      ),

      quote: os.onRamp.quote.handler(({ input, context }) =>
        mapErrors(ON_RAMP_REFUSALS, () =>
          quoteOnRamp(requireOnRamp(), {
            userId: getUserId(context),
            meta: context.clientMeta,
            ...input,
          }),
        ),
      ),

      checkout: os.onRamp.checkout.handler(({ input, context }) =>
        mapErrors(ON_RAMP_REFUSALS, () =>
          checkoutOnRamp(requireOnRamp(), {
            userId: getUserId(context),
            meta: context.clientMeta,
            fiatCurrency: input.fiatCurrency,
            fiatAmount: input.fiatAmount,
            currency: input.currency,
            network: input.network,
            idempotencyKey: input.idempotencyKey,
          }),
        ),
      ),

      order: os.onRamp.order.handler(({ input, context }) =>
        mapErrors({ NOT_FOUND: OnRampOrderNotFoundError, CONFLICT: OnRampUnavailableError }, () =>
          getOnRampOrder(requireOnRamp(), getUserId(context), input.purchaseId),
        ),
      ),

      webhook: onRampWebhookHandler(os, { onRamp, onRampWebhook, limiter }),
    },
  };
}
