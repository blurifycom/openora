import { ORPCError } from '@orpc/server';
import { getUserId, mapErrors } from '@openora/core/server';
import {
  BonusFundsLockedError,
  SwapLimitExceededError,
  SwapRefusedError,
} from '@openora/core/contracts';
import {
  WalletNotFoundError,
  InsufficientBalanceError,
  IdempotencyKeyReuseError,
} from '../service/shared/shared.errors.js';
import { SwapPairUnsupportedError, SwapUnavailableError } from '../service/swap/swap.errors.js';
import { quoteSwap } from '../service/swap/quote-swap.js';
import { swapCurrency } from '../service/swap/swap-currency.js';
import { reconcileSwapStatus } from '../service/swap/reconcile-swap-status.js';
import { throttleWebhook, type WalletOs, type WalletGroupDeps } from './shared.js';

export function swapRouter(os: WalletOs, { swap, swapWebhook, limiter }: WalletGroupDeps) {
  const requireSwap = () => {
    if (!swap) {
      throw new SwapUnavailableError();
    }
    return swap;
  };

  return {
    swap: {
      quote: os.swap.quote.handler(({ input, context }) =>
        mapErrors(
          {
            CONFLICT: [SwapUnavailableError, SwapPairUnsupportedError, SwapRefusedError],
            BAD_REQUEST: SwapLimitExceededError,
          },
          () => quoteSwap(requireSwap(), { userId: getUserId(context), ...input }),
        ),
      ),

      execute: os.swap.execute.handler(({ input, context }) =>
        mapErrors(
          {
            NOT_FOUND: WalletNotFoundError,
            CONFLICT: [
              SwapUnavailableError,
              SwapPairUnsupportedError,
              IdempotencyKeyReuseError,
              SwapRefusedError,
              BonusFundsLockedError,
            ],
            BAD_REQUEST: [InsufficientBalanceError, SwapLimitExceededError],
          },
          () => swapCurrency(requireSwap(), { userId: getUserId(context), ...input }),
        ),
      ),

      webhook: os.swap.webhook.handler(async ({ context }) => {
        await throttleWebhook(limiter, context);
        const rawBody = context.rawBody;
        if (
          !swap ||
          !swapWebhook ||
          rawBody === undefined ||
          !(await swapWebhook.verify(rawBody, context.request.headers))
        ) {
          throw new ORPCError('UNAUTHORIZED', { message: 'Invalid swap webhook signature' });
        }
        const event = swapWebhook.parse(rawBody, context.request.headers);
        if (event) {
          await reconcileSwapStatus(swap, event);
        }
        return { ok: true as const };
      }),
    },
  };
}
