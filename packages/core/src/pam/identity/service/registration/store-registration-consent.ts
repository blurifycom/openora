import { ORPCError } from '@orpc/server';
import { eq } from 'drizzle-orm';
import { createCell, type PlayerProvisioning } from '@openora/core/contracts';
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
  const progress = createCell({ registeredEmitted: false, playEligibilityPublished: false });
  const { playerId, consentStored } = await recordRegistrationConsent(
    deps,
    provisioning,
    registrant,
    async (tx, createdPlayerId) => {
      await deps.events.emitInTransaction(
        tx,
        'identity.user.registered',
        registeredEvent(registrant, createdPlayerId, true),
      );
      progress.update((done) => ({ ...done, registeredEmitted: true }));
      await deps.playEligibility.publish(tx as DrizzleTx, registrant.userId);
      progress.update((done) => ({ ...done, playEligibilityPublished: true }));
    },
  );
  return { playerId, consentStored, ...progress.get() };
}

async function recordRegistrationConsent(
  deps: IdentityDeps,
  provisioning: PlayerProvisioning,
  registrant: Registrant,
  onCreated: (tx: unknown, playerId: string) => Promise<void>,
) {
  const { userId, termsVersion } = registrant;
  const outcome = await createPlayerOrRollBack(deps, provisioning, registrant, onCreated);
  if (!outcome.created) {
    identityLogger.error(
      { userId, termsVersion },
      'registration consent not stored - player row already existed',
    );
  }
  return { playerId: outcome.playerId ?? null, consentStored: outcome.created };
}

async function createPlayerOrRollBack(
  deps: IdentityDeps,
  provisioning: PlayerProvisioning,
  { userId, termsVersion, consentAt, meta: { ip, userAgent }, acquisition }: Registrant,
  onCreated: (tx: unknown, playerId: string) => Promise<void>,
) {
  try {
    return await provisioning.createForRegistration(
      {
        userId,
        termsVersion,
        termsAcceptedAt: consentAt,
        ageAcceptedAt: consentAt,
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
}
