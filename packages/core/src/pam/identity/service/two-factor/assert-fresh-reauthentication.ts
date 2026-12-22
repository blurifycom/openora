import { ORPCError } from '@orpc/server';
import type { User, ClientMeta } from '@openora/core/contracts';
import type { DrizzleService, Auth } from '@openora/core/server';
import {
  type TwoFactorVerifyApi,
  resolveChallengeMethod,
  verifyChallengeCode,
} from './verify-challenge-code.js';
import { assertAccountPassword } from './assert-account-password.js';
import { assertTwoFactorNotLocked } from './assert-two-factor-not-locked.js';
import { recordTwoFactorFailure } from './record-two-factor-failure.js';
import { resetTwoFactorLockout } from './reset-two-factor-lockout.js';
import type { TwoFactorLockoutDeps } from './two-factor.types.js';

export async function assertFreshReauthentication({
  drizzle,
  auth,
  twoFactorLockout,
  userId,
  headers,
  currentPassword,
  totpCode,
  twoFactorEnabled,
  meta,
}: {
  drizzle: DrizzleService;
  auth: Auth;
  twoFactorLockout: TwoFactorLockoutDeps;
  userId: User['id'];
  headers: Headers;
  currentPassword: string;
  totpCode: string | undefined;
  twoFactorEnabled: boolean;
  meta: ClientMeta;
}): Promise<void> {
  await assertAccountPassword({ drizzle, auth, userId, password: currentPassword });

  if (!twoFactorEnabled) {
    return;
  }
  if (!totpCode) {
    throw new ORPCError('UNPROCESSABLE_CONTENT', {
      message: 'A second-factor code is required.',
    });
  }

  await assertTwoFactorNotLocked(twoFactorLockout, userId);
  const api = auth.api as unknown as TwoFactorVerifyApi;
  const challengeMethod = await resolveChallengeMethod(drizzle, userId);
  const verification = await verifyChallengeCode(
    api,
    challengeMethod,
    { code: totpCode, trustDevice: false },
    headers,
  );
  if (!verification.ok) {
    await recordTwoFactorFailure(twoFactorLockout, userId, challengeMethod, meta);
    throw new ORPCError('UNAUTHORIZED', { message: 'Invalid second-factor code.' });
  }
  await resetTwoFactorLockout(twoFactorLockout, userId);
}
