import * as z from 'zod';
import { MoneyAmountSchema, UuidSchema } from '@openora/core/contracts';
import { WalletCurrencyCodeSchema } from './shared.js';
import { oc, eventIterator } from '@orpc/contract';

export const WalletBalanceSchema = z.object({
  balance: MoneyAmountSchema,
  currency: WalletCurrencyCodeSchema,
  locked: MoneyAmountSchema.optional(),
  free: MoneyAmountSchema.optional(),
  bonusLocked: MoneyAmountSchema.optional(),
});

export const WalletBalancesSchema = z.object({
  activeCurrency: WalletCurrencyCodeSchema,
  balances: z.array(WalletBalanceSchema),
});

export const WalletBalanceChangeReasonSchema = z.enum([
  'deposit',
  'withdrawal',
  'adjustment',
  'swap',
  'gameplay',
]);

export type WalletBalanceChangeReason = z.infer<typeof WalletBalanceChangeReasonSchema>;

export const WalletBalanceUpdateSchema = z.object({
  eventId: UuidSchema,
  currency: WalletCurrencyCodeSchema,
  reason: WalletBalanceChangeReasonSchema,
});

export type WalletBalanceUpdate = z.infer<typeof WalletBalanceUpdateSchema>;

export const SetActiveCurrencyInputSchema = z.object({ currency: WalletCurrencyCodeSchema });

export const ActiveCurrencySchema = z.object({ activeCurrency: WalletCurrencyCodeSchema });

export const walletBalanceContract = {
  getBalance: oc.route({ method: 'GET', path: '/wallet/balance' }).output(WalletBalanceSchema),

  getBalances: oc.route({ method: 'GET', path: '/wallet/balances' }).output(WalletBalancesSchema),

  streamBalance: oc
    .route({ method: 'GET', path: '/wallet/balance/stream' })
    .output(eventIterator(WalletBalanceUpdateSchema)),

  setActiveCurrency: oc
    .route({ method: 'PUT', path: '/wallet/active-currency' })
    .input(SetActiveCurrencyInputSchema)
    .output(ActiveCurrencySchema),
};
