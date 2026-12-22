import { captureTimezone } from '../login/capture-timezone.js';
import type { IdentityDeps } from '../shared/deps.js';
import { registeredEvent } from './registered-event.js';
import type { Registrant, StoredRegistrationConsent } from './registration.types.js';

export async function finishRegistration(
  deps: IdentityDeps,
  registrant: Registrant,
  consent: StoredRegistrationConsent,
) {
  await captureTimezone(deps.playerProvisioning, registrant.userId, registrant.timezone);
  if (!consent.playEligibilityPublished) {
    await deps.playEligibility.sync(registrant.userId);
  }
  if (!consent.registeredEmitted) {
    deps.events.emit(
      'identity.user.registered',
      registeredEvent(
        registrant,
        consent.playerId ?? (await deps.identityReader.getPlayerIdByUserIdSafe(registrant.userId)),
        consent.consentStored,
      ),
    );
  }
}
