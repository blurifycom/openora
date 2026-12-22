import * as z from 'zod';
import {
  MoneyAmountSchema,
  CurrencyTickerSchema,
  TimestampSchema,
  UuidSchema,
} from '@openora/core/contracts';
import { isAbsentOrPositive, EligibleProductsInputSchema } from './shared.js';
import { oc } from '@orpc/contract';

const MAX_RACE_POSITIONS = 100;

export const RacePositionSchema = z.object({
  position: z.number().int().positive(),
  prize: MoneyAmountSchema.refine(isAbsentOrPositive, 'must be above zero'),
});

export type RacePosition = z.infer<typeof RacePositionSchema>;

export const RacePositionsSchema = z
  .array(RacePositionSchema)
  .min(1)
  .max(MAX_RACE_POSITIONS)
  .refine((positions) => {
    const sorted = positions.map((p) => p.position).sort((a, b) => a - b);
    return sorted.every((position, index) => position === index + 1);
  }, 'positions must run 1..N with no gap or duplicate');

export type RacePositions = z.infer<typeof RacePositionsSchema>;

export const RaceEligibleProductsSchema = z.array(z.string().trim().min(1).max(64)).max(50);

export type RaceEligibleProducts = z.infer<typeof RaceEligibleProductsSchema>;

const RaceFieldsShape = {
  name: z.string().min(1).max(200),
  currency: CurrencyTickerSchema,
  startAt: TimestampSchema,
  endAt: TimestampSchema,
  prizePool: MoneyAmountSchema.refine(isAbsentOrPositive, 'must be above zero'),
  positions: RacePositionsSchema,
  eligibleProducts: RaceEligibleProductsSchema,
} as const;

const RaceInputShape = { ...RaceFieldsShape, eligibleProducts: EligibleProductsInputSchema };

const raceDatesOrdered = (v: { startAt: string; endAt: string }) =>
  new Date(v.endAt).getTime() > new Date(v.startAt).getTime();

export const CreateRaceInputSchema = z
  .object(RaceInputShape)
  .refine(raceDatesOrdered, { message: 'endAt must be after startAt', path: ['endAt'] });

export type CreateRaceInput = z.infer<typeof CreateRaceInputSchema>;

export const UpdateRaceInputSchema = z
  .object({ raceId: UuidSchema, ...RaceInputShape })
  .refine(raceDatesOrdered, { message: 'endAt must be after startAt', path: ['endAt'] });

export type UpdateRaceInput = z.infer<typeof UpdateRaceInputSchema>;

export const RaceSchema = z.object({
  id: UuidSchema,
  ...RaceFieldsShape,
  closedAt: TimestampSchema.nullable(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

export type Race = z.infer<typeof RaceSchema>;

export const RaceLeaderboardEntrySchema = z.object({
  userId: UuidSchema,
  username: z.string(),
  wagered: MoneyAmountSchema,
  position: z.number().int().positive(),
});

export type RaceLeaderboardEntry = z.infer<typeof RaceLeaderboardEntrySchema>;

export const RaceOwnEntrySchema = z.object({
  userId: UuidSchema,
  wagered: MoneyAmountSchema,
  position: z.number().int().positive().nullable(),
  amountToNextPaidPosition: MoneyAmountSchema.nullable(),
});

export type RaceOwnEntry = z.infer<typeof RaceOwnEntrySchema>;

export const RaceForPlayerSchema = z.object({
  race: RaceSchema,
  podium: z.array(RaceLeaderboardEntrySchema).max(3),
  leaderboard: z.array(RaceLeaderboardEntrySchema).max(MAX_RACE_POSITIONS - 3),
  own: RaceOwnEntrySchema,
  participants: z.number().int().nonnegative(),
});

export type RaceForPlayer = z.infer<typeof RaceForPlayerSchema>;

export const raceContract = {
  listActive: oc.route({ method: 'GET', path: '/promo/races' }).output(z.array(RaceSchema)),

  get: oc
    .route({ method: 'GET', path: '/promo/races/{raceId}' })
    .input(z.object({ raceId: UuidSchema }))
    .output(RaceForPlayerSchema),
};

export const raceAdminContract = {
  list: oc.route({ method: 'GET', path: '/backoffice/promo/races' }).output(z.array(RaceSchema)),

  get: oc
    .route({ method: 'GET', path: '/backoffice/promo/races/{raceId}' })
    .input(z.object({ raceId: UuidSchema }))
    .output(RaceSchema),

  create: oc
    .route({ method: 'POST', path: '/backoffice/promo/races' })
    .input(CreateRaceInputSchema)
    .output(RaceSchema),

  update: oc
    .route({ method: 'PUT', path: '/backoffice/promo/races/{raceId}' })
    .input(UpdateRaceInputSchema)
    .output(RaceSchema),
};
