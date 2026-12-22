import { ORPCError } from '@orpc/server';
import type {
  TwoFactorChallengeMethod,
  User,
  ClientMeta,
  StepUpMethod,
} from '@openora/core/contracts';
import { assertAccountPassword } from './assert-account-password.js';
import { authApi } from '../shared/auth-api.js';
import type { IdentityDeps } from '../shared/deps.js';
import { ensureOk } from '../shared/ensure-ok.js';
import {
  verifyChallengeCode,
  resolveChallengeMethod,
  isLostBackupCodeRace,
} from './verify-challenge-code.js';
import { assertTwoFactorNotLocked } from './assert-two-factor-not-locked.js';
import { recordTwoFactorFailure } from './record-two-factor-failure.js';
import { resetTwoFactorLockout } from './reset-two-factor-lockout.js';

export function verifyUserChallengeCode(
  deps: IdentityDeps,
  method: TwoFactorChallengeMethod,
  body: { code: string; trustDevice: boolean },
  headers: Headers,
): Promise<globalThis.Response> {
  return verifyChallengeCode(authApi(deps), method, body, headers);
}

export async function assertFreshSecondFactor(
  deps: IdentityDeps,
  {
    userId,
    headers,
    meta,
    password,
    code,
    method,
  }: {
    userId: User['id'];
    headers: Headers;
    meta: ClientMeta;
    password: string;
    code: string;
    method: StepUpMethod;
  },
): Promise<TwoFactorChallengeMethod> {
  await assertTwoFactorNotLocked(deps.twoFactorLockout, userId);
  const challengeMethod =
    method === 'backup_code' ? 'backup_code' : await resolveChallengeMethod(deps.drizzle, userId);
  if (challengeMethod === 'backup_code') {
    try {
      await assertAccountPassword({ drizzle: deps.drizzle, auth: deps.auth, userId, password });
    } catch (err) {
      await recordTwoFactorFailure(deps.twoFactorLockout, userId, challengeMethod, meta);
      throw err;
    }
  }
  const res = await verifyUserChallengeCode(
    deps,
    challengeMethod,
    { code, trustDevice: false },
    headers,
  );
  if (isLostBackupCodeRace(res)) {
    throw new ORPCError('CONFLICT', { message: 'This backup code has just been used.' });
  }
  if (!res.ok) {
    await recordTwoFactorFailure(deps.twoFactorLockout, userId, challengeMethod, meta);
  }
  await ensureOk(res, { genericMessage: 'Invalid authenticator code' });
  await resetTwoFactorLockout(deps.twoFactorLockout, userId);
  deps.events.emit('identity.2fa.verified', {
    userId,
    playerId: await deps.identityReader.getPlayerIdByUserIdSafe(userId),
    method: challengeMethod,
    trustedDevice: false,
    ip: meta.ip ?? null,
    userAgent: meta.userAgent ?? null,
  });
  return challengeMethod;
}
