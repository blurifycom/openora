import * as z from 'zod';
import {
  UuidSchema,
  MoneyAmountSchema,
  CurrencyTickerSchema,
  CurrencyTickerInputSchema,
} from '@openora/core/contracts';

export const GAME_ROUND_STATUSES = ['active', 'completed', 'cancelled'] as const;

export const GameRoundStatusSchema = z.enum(GAME_ROUND_STATUSES);

export type GameRoundStatus = z.infer<typeof GameRoundStatusSchema>;

export const GameRoundSchema = z.object({
  id: UuidSchema,
  gameId: UuidSchema,
  userId: UuidSchema,
  status: GameRoundStatusSchema,
  betAmount: MoneyAmountSchema,
  winAmount: MoneyAmountSchema,
  currency: CurrencyTickerSchema,
  startedAt: z.string(),
  endedAt: z.string().nullable(),
});

export type GameRound = z.infer<typeof GameRoundSchema>;

export const PositiveMoneyAmountSchema = MoneyAmountSchema.refine((v) => Number(v) > 0, {
  message: 'must be greater than zero',
});

export const StartRoundInputSchema = z.object({
  gameId: UuidSchema,
  currency: CurrencyTickerInputSchema,
  betAmount: PositiveMoneyAmountSchema,
});

export const StartRoundOutputSchema = z.object({
  roundId: UuidSchema,
  launchUrl: z.string(),
  token: z.string(),
});

export const EndRoundInputSchema = z.object({
  roundId: UuidSchema,
});

export const EndRoundOutputSchema = z.object({
  success: z.literal(true),
  winAmount: MoneyAmountSchema,
});
