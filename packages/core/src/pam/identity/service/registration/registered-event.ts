import type { Registrant } from './registration.types.js';

export function registeredEvent(
  registrant: Registrant,
  playerId: string | null,
  consentStored: boolean,
) {
  return {
    userId: registrant.userId,
    playerId,
    countryCode: registrant.countryCode,
    ...(consentStored
      ? ({
          termsVersion: registrant.termsVersion,
          acceptedTerms: true,
          acceptedAge: true,
        } as const)
      : {}),
    ...(registrant.provider ? { provider: registrant.provider } : {}),
    ip: registrant.meta.ip,
    userAgent: registrant.meta.userAgent,
  };
}
