import * as z from 'zod';
import {
  UserIdInputSchema,
  BoundedReasonSchema,
  UuidSchema,
  TimestampSchema,
} from '@openora/core/contracts';
import { oc } from '@orpc/contract';

export const SetSportsbookRestrictionInputSchema = UserIdInputSchema.extend({
  reason: BoundedReasonSchema,
});

export type SetSportsbookRestrictionInput = z.infer<typeof SetSportsbookRestrictionInputSchema>;

export const SportsbookRestrictionSchema = z.object({
  userId: UuidSchema,
  restricted: z.boolean(),
  reason: z.string().nullable(),
  createdAt: TimestampSchema.nullable(),
});

export type SportsbookRestriction = z.infer<typeof SportsbookRestrictionSchema>;

export const restrictionAdminContract = {
  getRestriction: oc
    .route({ method: 'GET', path: '/backoffice/sportsbook/players/{userId}/restriction' })
    .input(UserIdInputSchema)
    .output(SportsbookRestrictionSchema),

  restrictPlayer: oc
    .route({ method: 'POST', path: '/backoffice/sportsbook/players/{userId}/restriction' })
    .input(SetSportsbookRestrictionInputSchema)
    .output(SportsbookRestrictionSchema),

  liftRestriction: oc
    .route({ method: 'DELETE', path: '/backoffice/sportsbook/players/{userId}/restriction' })
    .input(SetSportsbookRestrictionInputSchema)
    .output(SportsbookRestrictionSchema),
};
