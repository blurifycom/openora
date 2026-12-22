import { eq } from 'drizzle-orm';
import type { User, SocialSignInError } from '@openora/core/contracts';
import type { SocialServerContext } from '@openora/core/server';
import { user } from '../../schema/index.js';
import { finishRegistration } from '../registration/finish-registration.js';
import type { Registrant, StoredRegistrationConsent } from '../registration/registration.types.js';
import { storeRegistrationConsent } from '../registration/store-registration-consent.js';
import type { IdentityDeps } from '../shared/deps.js';
import { identityLogger } from '../shared/identity-logger.js';
import { parseSocialContext } from './parse-social-context.js';

export async function onSocialUserCreated(
  deps: IdentityDeps,
  {
    userId,
    serverContext,
  }: {
    userId: User['id'];
    serverContext: SocialServerContext;
  },
): Promise<SocialSignInError | null> {
  const context = parseSocialContext(serverContext);
  const provisioning = deps.playerProvisioning;
  if (!context || !provisioning) {
    await deps.drizzle.db.delete(user).where(eq(user.id, userId));
    return 'registration_unavailable';
  }
  const registrant: Registrant = {
    userId,
    termsVersion: context.termsVersion,
    consentAt: new Date(context.consentAt),
    meta: { ip: context.ip, userAgent: context.userAgent },
    acquisition: context.acquisition,
    timezone: context.timezone,
    countryCode: context.countryCode,
    provider: context.provider,
  };
  let consent: StoredRegistrationConsent;
  try {
    consent = await storeRegistrationConsent(deps, provisioning, registrant);
  } catch (err) {
    identityLogger.error({ err, userId }, 'social sign-up consent write failed');
    return 'unknown';
  }
  await finishRegistration(deps, registrant, consent).catch((err: unknown) => {
    identityLogger.error({ err, userId }, 'social sign-up registered but its follow-up failed');
  });
  return null;
}
