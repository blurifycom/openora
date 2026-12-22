import * as z from 'zod';
import {
  CurrencyTickerInputSchema,
  LanguageTagSchema,
  UuidSchema,
  CurrencyTickerSchema,
  TimestampSchema,
  PLAY_REFUSALS,
  queue,
} from '@openora/core/contracts';
import { oc } from '@orpc/contract';

export const IssueSportsbookSessionInputSchema = z.object({
  currency: CurrencyTickerInputSchema,
  locale: LanguageTagSchema.optional(),
});

export type IssueSportsbookSessionInput = z.infer<typeof IssueSportsbookSessionInputSchema>;

export const SportsbookSessionSchema = z.object({
  sessionId: UuidSchema,
  token: z.string(),
  launchUrl: z.url({ protocol: /^https$/ }).nullable(),
  currency: CurrencyTickerSchema,
  expiresAt: TimestampSchema,
  browseOnly: z.boolean(),
});

export type SportsbookSession = z.infer<typeof SportsbookSessionSchema>;

export const SPORTSBOOK_UNAVAILABLE_REASONS = ['unavailable', 'geo_restricted'] as const;

export const SportsbookUnavailableReasonSchema = z.enum(SPORTSBOOK_UNAVAILABLE_REASONS);

export type SportsbookUnavailableReason = z.infer<typeof SportsbookUnavailableReasonSchema>;

export const SPORTSBOOK_SESSION_REFUSAL_REASONS = [
  ...SPORTSBOOK_UNAVAILABLE_REASONS,
  'currency_not_offered',
  'provider_unavailable',
  'player_blocked',
  ...PLAY_REFUSALS,
] as const;

export const SportsbookSessionRefusalReasonSchema = z.enum(SPORTSBOOK_SESSION_REFUSAL_REASONS);

export type SportsbookSessionRefusalReason = z.infer<typeof SportsbookSessionRefusalReasonSchema>;

export const SportsbookAvailabilitySchema = z.object({
  available: z.boolean(),
  reason: SportsbookUnavailableReasonSchema.nullable(),
});

export type SportsbookAvailability = z.infer<typeof SportsbookAvailabilitySchema>;

export const RevokeSportsbookSessionInputSchema = z.object({
  sessionId: UuidSchema.optional(),
});

export type RevokeSportsbookSessionInput = z.infer<typeof RevokeSportsbookSessionInputSchema>;

export const RevokeSportsbookSessionOutputSchema = z.object({
  revoked: z.int().nonnegative(),
});

export type RevokeSportsbookSessionOutput = z.infer<typeof RevokeSportsbookSessionOutputSchema>;

export const SPORTSBOOK_RG_REVOKE_QUEUE = queue('sportsbook.rg-revoke');

export const SPORTSBOOK_RG_REVOKE_TRIGGERS = [
  'rg.cooling_off.activated',
  'rg.self_exclusion.activated',
] as const;

export const SportsbookRgRevokeJobSchema = z.object({
  userId: UuidSchema,
  trigger: z.enum(SPORTSBOOK_RG_REVOKE_TRIGGERS),
});

export type SportsbookRgRevokeJob = z.infer<typeof SportsbookRgRevokeJobSchema>;

export const sportsbookSessionContract = {
  availability: oc
    .route({ method: 'GET', path: '/sportsbook/availability' })
    .output(SportsbookAvailabilitySchema),

  issueSession: oc
    .route({ method: 'POST', path: '/sportsbook/session' })
    .input(IssueSportsbookSessionInputSchema)
    .output(SportsbookSessionSchema),

  revokeSession: oc
    .route({ method: 'DELETE', path: '/sportsbook/session' })
    .input(RevokeSportsbookSessionInputSchema)
    .output(RevokeSportsbookSessionOutputSchema),
};
