import type {
  User,
  ClientMeta,
  RegistrationAcquisition,
  SocialProvider,
} from '@openora/core/contracts';

export type Registrant = {
  userId: User['id'];
  termsVersion: string;
  consentAt: Date;
  meta: ClientMeta;
  acquisition: RegistrationAcquisition | undefined;
  timezone: string | undefined;
  countryCode: string | null;
  provider?: SocialProvider;
};

export type StoredRegistrationConsent = {
  playerId: string | null;
  consentStored: boolean;
  registeredEmitted: boolean;
  playEligibilityPublished: boolean;
};
