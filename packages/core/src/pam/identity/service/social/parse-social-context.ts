import * as z from 'zod';
import {
  SocialProviderSchema,
  RegistrationAcquisitionSchema,
  TimezoneSchema,
} from '@openora/core/contracts';
import type { SocialServerContext } from '@openora/core/server';
import { identityLogger } from '../shared/identity-logger.js';

export const SocialServerContextSchema = z.object({
  provider: SocialProviderSchema,
  termsVersion: z.string().min(1),
  consentAt: z.iso.datetime(),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
  countryCode: z.string().nullable(),
  acquisition: RegistrationAcquisitionSchema.optional(),
  timezone: TimezoneSchema.optional(),
});

export type SocialSignInContext = z.infer<typeof SocialServerContextSchema>;

export function parseSocialContext(serverContext: SocialServerContext): SocialSignInContext | null {
  const parsed = SocialServerContextSchema.safeParse(serverContext);
  if (!parsed.success) {
    identityLogger.warn('social sign-in reached account creation without its consent context');
    return null;
  }
  return parsed.data;
}
