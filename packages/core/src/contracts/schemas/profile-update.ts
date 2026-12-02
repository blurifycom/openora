import * as z from 'zod';
import { PlayerSchema } from './player.js';

export const ProfileUpdateChangesSchema = PlayerSchema.pick({
  firstName: true,
  lastName: true,
  dateOfBirth: true,
  phone: true,
  country: true,
  bio: true,
  currency: true,
  timezone: true,
  hideUsernameOnLeaderboards: true,
  allowFriendRequests: true,
  showOnlineStatusToFriends: true,
})
  .extend({ timezoneUpdatedAt: z.date().nullable() })
  .partial();
export type ProfileUpdateChanges = z.infer<typeof ProfileUpdateChangesSchema>;

export const ProfileUpdateDecisionSchema = z.discriminatedUnion('allowed', [
  z.object({ allowed: z.literal(true) }),
  z.object({ allowed: z.literal(false), reason: z.string().min(1) }),
]);
export type ProfileUpdateDecision = z.infer<typeof ProfileUpdateDecisionSchema>;
