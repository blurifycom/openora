import { ORPCError } from '@orpc/server';
import { eq } from 'drizzle-orm';
import type {
  PlayerProvisioning,
  User,
  ClientMeta,
  RegistrationAcquisition,
} from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { user } from '../../schema/index.js';
import type { IdentityDeps } from '../shared/deps.js';
import { identityLogger } from '../shared/identity-logger.js';
import { registeredEvent } from './registered-event.js';
import type { Registrant, StoredRegistrationConsent } from './registration.types.js';

export async function storeRegistrationConsent(
  deps: IdentityDeps,
  provisioning: PlayerProvisioning,
  registrant: Registrant,
): Promise<StoredRegistrationConsent> {
  let registeredEmitted = false;
  let playEligibilityPublished = false;
  const { playerId, consentStored } = await recordRegistrationConsent(
    deps,
    provisioning,
    registrant.userId,
    registrant.termsVersion,
    registrant.consentAt,
    registrant.meta,
    registrant.acquisition,
    async (tx, createdPlayerId) => {
      await deps.events.emitInTransaction(
        tx,
        'identity.user.registered',
        registeredEvent(registrant, createdPlayerId, true),
      );
      registeredEmitted = true;
      await deps.playEligibility.publish(tx as DrizzleTx, registrant.userId);
      playEligibilityPublished = true;
    },
  );
  return { playerId, consentStored, registeredEmitted, playEligibilityPublished };
}

async function recordRegistrationConsent(
  deps: IdentityDeps,
  provisioning: PlayerProvisioning,
  userId: User['id'],
  termsVersion: string,
  now: Date,
  { ip, userAgent }: ClientMeta,
  acquisition: RegistrationAcquisition | undefined,
  onCreated: (tx: unknown, playerId: string) => Promise<void>,
) {
  let outcome: Awaited<ReturnType<PlayerProvisioning['createForRegistration']>>;
  try {
    outcome = await provisioning.createForRegistration(
      {
        userId,
        termsVersion,
        termsAcceptedAt: now,
        ageAcceptedAt: now,
        registrationIp: ip,
        registrationUserAgent: userAgent,
        ...(acquisition ? { acquisition } : {}),
      },
      onCreated,
    );
  } catch (err) {
    identityLogger.error({ err, userId }, 'registration consent write failed - rolling back user');
    await deps.drizzle.db.delete(user).where(eq(user.id, userId));
    throw new ORPCError('INTERNAL_SERVER_ERROR', { message: 'Registration is unavailable' });
  }
  if (!outcome.created) {
    identityLogger.error(
      { userId, termsVersion },
      'registration consent not stored - player row already existed',
    );
  }
  return { playerId: outcome.playerId ?? null, consentStored: outcome.created };
}
