import { ORPCError } from '@orpc/server';
import { eq } from 'drizzle-orm';
import {
  type User,
  type ClientMeta,
  SocialProviderSchema,
  makeRateLimitKey,
  RATE_LIMIT_KEYS,
} from '@openora/core/contracts';
import {
  type SocialServerContext,
  type SocialSessionVerdict,
  getCurrentClientMeta,
} from '@openora/core/server';
import { user, session } from '../../schema/index.js';
import { captureTimezone } from '../login/capture-timezone.js';
import { EMAIL_VERIFICATION_RATE_LIMIT } from '../email/send-email-verification.js';
import { assertLoginNotBlocked } from '../login/assert-login-not-blocked.js';
import { assertCountryAllowed } from '../eligibility/assert-country-allowed.js';
import { authApi } from '../shared/auth-api.js';
import type { IdentityDeps } from '../shared/deps.js';
import { identityLogger } from '../shared/identity-logger.js';
import { resolveTwoFactorMethod } from '../two-factor/resolve-two-factor-method.js';
import { SocialServerContextSchema } from './parse-social-context.js';
import { refuseNonPlayerAudience } from './review-social-link.js';

export async function reviewSocialSession(
  deps: IdentityDeps,
  {
    userId,
    sessionToken,
    provider,
    serverContext,
  }: {
    userId: User['id'];
    sessionToken: string;
    provider: string;
    serverContext: SocialServerContext;
  },
): Promise<SocialSessionVerdict> {
  const meta = getCurrentClientMeta();
  const [account] = await deps.drizzle.db
    .select({
      id: user.id,
      email: user.email,
      emailVerified: user.emailVerified,
      isActive: user.isActive,
      rgBlocked: user.rgBlocked,
      rgBlockedUntil: user.rgBlockedUntil,
      lockoutUntil: user.lockoutUntil,
      role: user.role,
      twoFactorEnabled: user.twoFactorEnabled,
    })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  if (!account) {
    return { kind: 'refuse', error: 'unknown' };
  }
  const gate = await checkSocialAccountAccess(deps, account, meta);
  if (gate.error !== null) {
    return { kind: 'refuse', error: gate.error };
  }
  const { playerId } = gate;
  if (!account.emailVerified) {
    await sendSocialEmailVerification(deps, account.email);
    return { kind: 'refuse', error: 'email_verification_required' };
  }
  if (account.twoFactorEnabled) {
    return { kind: 'two_factor', twoFactorMethod: await resolveTwoFactorMethod(deps, account.id) };
  }
  await completeSocialSignIn(deps, {
    userId,
    sessionToken,
    provider,
    serverContext,
    playerId,
    meta,
  });
  return { kind: 'allow' };
}

async function checkSocialAccountAccess(
  deps: IdentityDeps,
  account: Parameters<typeof assertLoginNotBlocked>[1] &
    Pick<typeof user.$inferSelect, 'email' | 'role' | 'lockoutUntil'>,
  meta: ClientMeta,
) {
  if (refuseNonPlayerAudience(deps, account, meta)) {
    return { error: 'account_restricted' as const };
  }
  if (
    (deps.options?.lockout?.enabled ?? true) &&
    account.lockoutUntil &&
    account.lockoutUntil > new Date()
  ) {
    return { error: 'account_restricted' as const };
  }
  const login = await assertLoginNotBlocked(deps, account, meta).then(
    (playerId) => ({ playerId }),
    (err: unknown) => {
      if (err instanceof ORPCError && err.code === 'FORBIDDEN') {
        return null;
      }
      throw err;
    },
  );
  if (!login) {
    return { error: 'account_restricted' as const };
  }
  const { ip, userAgent } = meta;
  try {
    await assertCountryAllowed(deps.geoCheck, account, ip, (countryCode) => {
      deps.events.emit('identity.user.login.failed', {
        email: account.email,
        reason: 'geo_blocked',
        countryCode,
        ip,
        userAgent,
      });
    });
  } catch (err) {
    if (err instanceof ORPCError && err.code === 'FORBIDDEN') {
      return { error: 'registration_unavailable' as const };
    }
    throw err;
  }
  return { error: null, playerId: login.playerId };
}

async function completeSocialSignIn(
  deps: IdentityDeps,
  {
    userId,
    sessionToken,
    provider,
    serverContext,
    playerId,
    meta: { ip, userAgent },
  }: {
    userId: User['id'];
    sessionToken: string;
    provider: string;
    serverContext: SocialServerContext;
    playerId: string | null;
    meta: ClientMeta;
  },
) {
  const method = SocialProviderSchema.parse(provider);
  await deps.drizzle.db
    .update(session)
    .set({ ipAddress: ip, userAgent })
    .where(eq(session.token, sessionToken));
  const context = SocialServerContextSchema.safeParse(serverContext);
  await captureTimezone(
    deps.playerProvisioning,
    userId,
    context.success ? context.data.timezone : undefined,
  );
  deps.events.emit('identity.user.login', { userId, playerId, provider: method, ip, userAgent });
  deps.events.emit('identity.authentication.succeeded', {
    userId,
    playerId,
    method,
    ip,
    userAgent,
  });
}

async function sendSocialEmailVerification(deps: IdentityDeps, email: string) {
  const quota = await deps.limiter.consume(
    makeRateLimitKey(RATE_LIMIT_KEYS.EMAIL_VERIFICATION, email),
    EMAIL_VERIFICATION_RATE_LIMIT,
  );
  if (!quota.allowed) {
    return;
  }
  const response = await authApi(deps).sendVerificationOTP({
    body: { email, type: 'email-verification' },
    headers: new Headers(),
    asResponse: true,
  });
  if (!response.ok) {
    identityLogger.error(
      { status: response.status },
      'verification code could not be sent - player must request a new one',
    );
  }
}
