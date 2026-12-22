import { eq } from 'drizzle-orm';
import type { FreshReauthentication, FreshReauthenticationVerdict } from '@openora/core/contracts';
import type { DrizzleService, Auth } from '@openora/core/server';
import { nodeHeadersToHeaders } from '../../../shared/headers-mapper.js';
import { user } from '../../schema/index.js';
import { isActiveLockout } from '../login/make-login-security-state.js';
import {
  resolveChallengeMethod,
  verifyChallengeCode,
  type TwoFactorVerifyApi,
} from './verify-challenge-code.js';
import { accountPasswordMatches } from './assert-account-password.js';
import { countTwoFactorFailure } from './record-two-factor-failure.js';
import { resetTwoFactorLockout } from './reset-two-factor-lockout.js';
import type { TwoFactorLockoutDeps } from './two-factor.types.js';

export type FreshReauthenticationServiceDeps = {
  drizzle: DrizzleService;
  auth: Auth;
  twoFactorLockout: TwoFactorLockoutDeps;
};

async function assert(
  deps: FreshReauthenticationServiceDeps,
  {
    userId,
    headers,
    currentPassword,
    totpCode,
    meta,
  }: Parameters<FreshReauthentication['assert']>[0],
): Promise<FreshReauthenticationVerdict> {
  const [caller] = await deps.drizzle.db
    .select({
      twoFactorEnabled: user.twoFactorEnabled,
      lockoutUntil: user.twoFactorLockoutUntil,
    })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  if (!caller) {
    return { status: 'password_invalid' };
  }
  if (caller.lockoutUntil && isActiveLockout(caller.lockoutUntil)) {
    return { status: 'locked', lockedUntil: caller.lockoutUntil };
  }
  const passwordMatches = await accountPasswordMatches({
    drizzle: deps.drizzle,
    auth: deps.auth,
    userId,
    password: currentPassword,
  });
  if (!passwordMatches) {
    return { status: 'password_invalid' };
  }
  if (!caller.twoFactorEnabled) {
    return { status: 'ok' };
  }
  if (!totpCode) {
    return { status: 'second_factor_required' };
  }

  const challengeMethod = await resolveChallengeMethod(deps.drizzle, userId);
  const verification = await verifyChallengeCode(
    deps.auth.api as unknown as TwoFactorVerifyApi,
    challengeMethod,
    { code: totpCode, trustDevice: false },
    nodeHeadersToHeaders(headers),
  );
  if (!verification.ok) {
    const { attemptsRemaining, lockoutUntil } = await countTwoFactorFailure(
      deps.twoFactorLockout,
      userId,
      challengeMethod,
      meta,
    );
    if (lockoutUntil) {
      return { status: 'locked', lockedUntil: lockoutUntil };
    }
    return attemptsRemaining === undefined
      ? { status: 'second_factor_invalid' }
      : { status: 'second_factor_invalid', attemptsLeft: attemptsRemaining };
  }
  await resetTwoFactorLockout(deps.twoFactorLockout, userId);
  return { status: 'ok' };
}

export function createFreshReauthenticationService(deps: FreshReauthenticationServiceDeps) {
  return {
    assert: (input: Parameters<FreshReauthentication['assert']>[0]) => assert(deps, input),
  } satisfies FreshReauthentication;
}

export type FreshReauthenticationService = ReturnType<typeof createFreshReauthenticationService>;
