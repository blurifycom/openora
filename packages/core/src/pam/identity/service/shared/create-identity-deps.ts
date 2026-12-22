import { eq } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { createAuth, getCurrentClientMeta } from '@openora/core/server';
import { user, session, account, verification, twoFactor } from '../../schema/index.js';
import { dispatchOtpMail } from '../email/dispatch-otp-mail.js';
import { clearLockout } from '../login/clear-lockout.js';
import { endSessionsAfterReset } from '../password/end-sessions-after-reset.js';
import { isAdminPasswordReset } from '../password/is-admin-password-reset.js';
import { onSocialAccountLinked } from '../social/on-social-account-linked.js';
import { onSocialUserCreated } from '../social/on-social-user-created.js';
import { prepareSocialUser } from '../social/prepare-social-user.js';
import { reviewSocialLink } from '../social/review-social-link.js';
import { reviewSocialSession } from '../social/review-social-session.js';
import { authApi } from './auth-api.js';
import type { IdentityDeps } from './deps.js';
import { ensureOk } from './ensure-ok.js';

export const AUTH_SCHEMA = { user, session, account, verification, twoFactor };

export type IdentityServiceDeps = Omit<IdentityDeps, 'auth' | 'existingAccountSignUps'> & {
  twoFactorIssuer?: string;
};

export function createIdentityDeps({ twoFactorIssuer, ...ports }: IdentityServiceDeps) {
  const deps: IdentityDeps = {
    ...ports,
    existingAccountSignUps: new Set<string>(),
    auth: createIdentityAuth({ ...ports, twoFactorIssuer }, () => deps),
  };
  return deps;
}

function createIdentityAuth(
  {
    drizzle,
    social,
    mailDispatch,
    twoFactorDelivery,
    twoFactorIssuer,
    platformConfig,
  }: IdentityServiceDeps,
  identity: () => IdentityDeps,
): IdentityDeps['auth'] {
  return createAuth({
    db: drizzle.db,
    schema: AUTH_SCHEMA,
    ...(social ? { social: { ...social, hooks: socialHooks(identity) } } : {}),
    dispatchOtpMail: (args) => dispatchOtpMail(identity(), mailDispatch, args),
    twoFactor: {
      sendOtp: (args) => twoFactorDelivery.deliver(args),
      issuer: twoFactorIssuer,
    },
    requireEmailVerification: platformConfig?.registration?.requireEmailVerification ?? false,
    isExistingAccountSignUp: (email) => identity().existingAccountSignUps.has(email.toLowerCase()),
    isAdminPasswordReset: (email) => isAdminPasswordReset(identity(), email),
    onExistingUserSignUp: (existing) => sendExistingAccountReset(identity(), existing.email),
    onPasswordReset: (resetUser) => finishPasswordReset(identity(), resetUser.id),
  });
}

function socialHooks(identity: () => IdentityDeps) {
  return {
    prepareUser: (args: Parameters<typeof prepareSocialUser>[1]) =>
      prepareSocialUser(identity(), args),
    onUserCreated: (args: Parameters<typeof onSocialUserCreated>[1]) =>
      onSocialUserCreated(identity(), args),
    reviewLink: (args: Parameters<typeof reviewSocialLink>[1]) =>
      reviewSocialLink(identity(), args),
    onAccountLinked: (args: Parameters<typeof onSocialAccountLinked>[1]) =>
      onSocialAccountLinked(identity(), args),
    reviewSession: (args: Parameters<typeof reviewSocialSession>[1]) =>
      reviewSocialSession(identity(), args),
  };
}

async function sendExistingAccountReset(deps: IdentityDeps, email: string) {
  const key = email.toLowerCase();
  deps.existingAccountSignUps.add(key);
  try {
    const response = await authApi(deps).requestPasswordResetEmailOTP({
      body: { email },
      headers: new Headers(),
      asResponse: true,
    });
    await ensureOk(response);
  } finally {
    deps.existingAccountSignUps.delete(key);
  }
}

async function finishPasswordReset(deps: IdentityDeps, userId: User['id']) {
  await deps.drizzle.db.update(user).set({ passwordMeetsPolicy: true }).where(eq(user.id, userId));
  const meta = getCurrentClientMeta();
  deps.events.emit('identity.password.reset', {
    userId,
    playerId: await deps.identityReader.getPlayerIdByUserIdSafe(userId),
    ...meta,
  });
  await clearLockout(deps, userId);
  await endSessionsAfterReset(deps, userId, meta);
}
