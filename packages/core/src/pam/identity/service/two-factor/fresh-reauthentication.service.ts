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

export class FreshReauthenticationService implements FreshReauthentication {
  private readonly drizzle: DrizzleService;
  private readonly auth: Auth;
  private readonly twoFactorLockout: TwoFactorLockoutDeps;

  constructor({ drizzle, auth, twoFactorLockout }: FreshReauthenticationServiceDeps) {
    this.drizzle = drizzle;
    this.auth = auth;
    this.twoFactorLockout = twoFactorLockout;
  }

  async assert({
    userId,
    headers,
    currentPassword,
    totpCode,
    meta,
  }: Parameters<FreshReauthentication['assert']>[0]): Promise<FreshReauthenticationVerdict> {
    const [caller] = await this.drizzle.db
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
      drizzle: this.drizzle,
      auth: this.auth,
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

    const challengeMethod = await resolveChallengeMethod(this.drizzle, userId);
    const verification = await verifyChallengeCode(
      this.auth.api as unknown as TwoFactorVerifyApi,
      challengeMethod,
      { code: totpCode, trustDevice: false },
      nodeHeadersToHeaders(headers),
    );
    if (!verification.ok) {
      const { attemptsRemaining, lockoutUntil } = await countTwoFactorFailure(
        this.twoFactorLockout,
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
    await resetTwoFactorLockout(this.twoFactorLockout, userId);
    return { status: 'ok' };
  }
}
