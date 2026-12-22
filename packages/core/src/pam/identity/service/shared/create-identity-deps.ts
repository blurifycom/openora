import { eq } from 'drizzle-orm';
import type {
  AuditWritePort,
  IdentityReader,
  MailDispatchPort,
  IdentityServiceOptions,
  RateLimiterAdapter,
  RateLimitKey,
  PlatformConfig,
  AvatarPolicy,
  GeoCheckCommands,
  PlayerProvisioning,
  CacheAdapter,
} from '@openora/core/contracts';
import {
  DrizzleService,
  type EventBus,
  type SocialAuthConfig,
  createAuth,
  getCurrentClientMeta,
} from '@openora/core/server';
import { user, session, account, verification, twoFactor } from '../../schema/index.js';
import { dispatchOtpMail } from '../email/dispatch-otp-mail.js';
import { clearLockout } from '../login/clear-lockout.js';
import { endSessionsAfterReset } from '../password/end-sessions-after-reset.js';
import { isAdminPasswordReset } from '../password/is-admin-password-reset.js';
import type { PlayEligibilityPublisher } from '../eligibility/play-eligibility-publisher.js';
import type { SessionDeps } from '../session/session.types.js';
import { onSocialAccountLinked } from '../social/on-social-account-linked.js';
import { onSocialUserCreated } from '../social/on-social-user-created.js';
import { prepareSocialUser } from '../social/prepare-social-user.js';
import { reviewSocialLink } from '../social/review-social-link.js';
import { reviewSocialSession } from '../social/review-social-session.js';
import type { TrustedDeviceDeps } from '../device/device.types.js';
import type { TwoFactorDeliveryService } from '../two-factor/two-factor-delivery.service.js';
import type { TwoFactorLockoutDeps } from '../two-factor/two-factor.types.js';
import { authApi } from './auth-api.js';
import type { IdentityDeps } from './deps.js';
import { ensureOk } from './ensure-ok.js';

export const AUTH_SCHEMA = { user, session, account, verification, twoFactor };

export type IdentityServiceDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  audit: AuditWritePort;
  identityReader: IdentityReader;
  mailDispatch?: MailDispatchPort;
  options?: IdentityServiceOptions;
  limiter?: RateLimiterAdapter<RateLimitKey>;
  platformConfig?: PlatformConfig;
  avatarPolicy?: AvatarPolicy;
  geoCheck?: GeoCheckCommands;
  playerProvisioning?: PlayerProvisioning;
  cache?: CacheAdapter;
  trustedDevices: TrustedDeviceDeps;
  twoFactorLockout: TwoFactorLockoutDeps;
  twoFactorDelivery: TwoFactorDeliveryService;
  twoFactorIssuer?: string;
  sessions: SessionDeps;
  playEligibility: PlayEligibilityPublisher;
  social?: SocialAuthConfig;
};

export function createIdentityDeps({
  drizzle,
  events,
  audit,
  identityReader,
  mailDispatch,
  options,
  limiter,
  platformConfig,
  avatarPolicy,
  geoCheck,
  playerProvisioning,
  cache,
  trustedDevices,
  twoFactorLockout,
  twoFactorDelivery,
  twoFactorIssuer,
  sessions,
  playEligibility,
  social,
}: IdentityServiceDeps): IdentityDeps {
  const deps: IdentityDeps = {
    existingAccountSignUps: new Set<string>(),
    drizzle,
    events,
    audit,
    identityReader,
    mailDispatch,
    options,
    limiter,
    platformConfig,
    avatarPolicy,
    geoCheck,
    playerProvisioning,
    cache,
    trustedDevices,
    twoFactorLockout,
    twoFactorDelivery,
    sessions,
    playEligibility,
    social,
    auth: createAuth({
      db: drizzle.db,
      schema: AUTH_SCHEMA,
      ...(social
        ? {
            social: {
              ...social,
              hooks: {
                prepareUser: (args) => prepareSocialUser(deps, args),
                onUserCreated: (args) => onSocialUserCreated(deps, args),
                reviewLink: (args) => reviewSocialLink(deps, args),
                onAccountLinked: (args) => onSocialAccountLinked(deps, args),
                reviewSession: (args) => reviewSocialSession(deps, args),
              },
            },
          }
        : {}),
      ...(mailDispatch
        ? {
            dispatchOtpMail: (args) => dispatchOtpMail(deps, mailDispatch, args),
          }
        : {}),
      twoFactor: {
        sendOtp: (args) => twoFactorDelivery.deliver(args),
        issuer: twoFactorIssuer,
      },
      requireEmailVerification: platformConfig?.registration?.requireEmailVerification ?? false,
      isExistingAccountSignUp: (lookupEmail) =>
        deps.existingAccountSignUps.has(lookupEmail.toLowerCase()),
      isAdminPasswordReset: (lookupEmail) => isAdminPasswordReset(deps, lookupEmail),
      onExistingUserSignUp: async (existing) => {
        const key = existing.email.toLowerCase();
        deps.existingAccountSignUps.add(key);
        try {
          const response = await authApi(deps).requestPasswordResetEmailOTP({
            body: { email: existing.email },
            headers: new Headers(),
            asResponse: true,
          });
          await ensureOk(response);
        } finally {
          deps.existingAccountSignUps.delete(key);
        }
      },
      onPasswordReset: async (resetUser) => {
        await deps.drizzle.db
          .update(user)
          .set({ passwordMeetsPolicy: true })
          .where(eq(user.id, resetUser.id));
        const meta = getCurrentClientMeta();
        deps.events.emit('identity.password.reset', {
          userId: resetUser.id,
          playerId: await deps.identityReader.getPlayerIdByUserIdSafe(resetUser.id),
          ...meta,
        });
        await clearLockout(deps, resetUser.id);
        await endSessionsAfterReset(deps, resetUser.id, meta);
      },
    }),
  };
  return deps;
}
