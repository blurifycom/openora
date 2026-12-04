import * as z from 'zod';
import { CurrencyTickerSchema, MoneyAmountSchema, UuidSchema } from '../schemas/common.js';
import { WalletRailSchema } from '../schemas/wallet-tx.js';
import { createToken, type Token } from './token.js';

export const WithdrawalScreeningInputSchema = z.object({
  userId: UuidSchema,
  playerId: UuidSchema.nullable(),
  transactionId: UuidSchema,
  amount: MoneyAmountSchema,
  currency: CurrencyTickerSchema,
  rail: WalletRailSchema,
  network: z.string().nullable(),
  destinationAddress: z.string().nullable(),
  destinationTag: z.string().nullable(),
});
export type WithdrawalScreeningInput = z.infer<typeof WithdrawalScreeningInputSchema>;

export const WithdrawalScreeningResultSchema = z.object({ reviewRequired: z.boolean() });
export type WithdrawalScreeningResult = z.infer<typeof WithdrawalScreeningResultSchema>;

export type WithdrawalScreener = {
  screen(input: WithdrawalScreeningInput): Promise<WithdrawalScreeningResult>;
};

export const WITHDRAWAL_SCREENER: Token<WithdrawalScreener> =
  createToken<WithdrawalScreener>('WITHDRAWAL_SCREENER');
