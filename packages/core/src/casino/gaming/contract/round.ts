import * as z from 'zod';
import {
  UuidSchema,
  MoneyAmountSchema,
  CurrencyTickerSchema,
  CurrencyTickerInputSchema,
} from '@openora/core/contracts';
import { oc } from '@orpc/contract';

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

export const roundContract = {
  startRound: oc
    .route({ method: 'POST', path: '/gaming/rounds/start' })
    .input(StartRoundInputSchema)
    .output(StartRoundOutputSchema),

  endRound: oc
    .route({ method: 'POST', path: '/gaming/rounds/{roundId}/end' })
    .input(EndRoundInputSchema)
    .output(EndRoundOutputSchema),

  listRounds: oc.route({ method: 'GET', path: '/gaming/rounds' }).output(z.array(GameRoundSchema)),
};
