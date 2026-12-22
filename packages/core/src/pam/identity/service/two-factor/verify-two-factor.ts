import * as z from 'zod';
import { ORPCError } from '@orpc/server';
import { eq, and } from 'drizzle-orm';
import {
  MINUTE_MS,
  type ClientMeta,
  type User,
  type Verify2faInput,
} from '@openora/core/contracts';
import { type NodeHeaders, extractClientMeta, assertRateLimit } from '@openora/core/server';
import { nodeHeadersToHeaders } from '../../../shared/headers-mapper.js';
import { session, user } from '../../schema/index.js';
import { captureTimezone } from '../login/capture-timezone.js';
import { accountRole } from '../login/account-role.js';
import { assertChallengedAccountNotBlocked } from '../login/assert-login-not-blocked.js';
import { assertCountryAllowed } from '../eligibility/assert-country-allowed.js';
import { SUCCESS } from '../shared/auth-api.js';
import { currentUserId } from '../shared/current-user-id.js';
import type { IdentityDeps } from '../shared/deps.js';
import { ensureOk } from '../shared/ensure-ok.js';
import { forwardCookies } from '../shared/forward-cookies.js';
import { rememberTrustedDevice } from '../device/remember-trusted-device.js';
import { isLostBackupCodeRace } from './verify-challenge-code.js';
import { resolvePendingUserId } from './resolve-pending-user-id.js';
import { assertTwoFactorNotLocked } from './assert-two-factor-not-locked.js';
import { recordTwoFactorFailure } from './record-two-factor-failure.js';
import { resetTwoFactorLockout } from './reset-two-factor-lockout.js';
import { verifyUserChallengeCode } from './assert-fresh-second-factor.js';
import { requiresTwoFactorEveryLogin } from './requires-two-factor-every-login.js';
import { twoFactorPendingCookie } from './two-factor-pending-cookie.js';

const TwoFactorVerificationResponseSchema = z.object({
  token: z.string(),
  user: z.object({ id: z.string() }).optional(),
});

const VERIFY_2FA_RATE_LIMIT = { limit: 5, windowMs: 5 * MINUTE_MS, onUnavailable: 'deny' } as const;

export async function verifyTwoFactor(
  deps: IdentityDeps,
  input: Verify2faInput,
  reqHeaders: NodeHeaders,
  resHeaders: Headers,
) {
  const { ip, userAgent } = extractClientMeta(reqHeaders);
  const headers = nodeHeadersToHeaders(reqHeaders);
  const { sessionUserId, challengedUserId } = await openChallenge(deps, headers, ip);
  const trustDevice = await mayTrustDevice(deps, input, challengedUserId);
  const body = { code: input.code, trustDevice };
  const res = await verifyUserChallengeCode(deps, input.method, body, headers);
  if (!res.ok && challengedUserId && !isLostBackupCodeRace(res)) {
    await recordTwoFactorFailure(deps.twoFactorLockout, challengedUserId, input.method, {
      ip,
      userAgent,
    });
  }
  await ensureOk(res);
  if (!sessionUserId) {
    await assertSessionOfChallengedUser(deps, res, challengedUserId);
  }
  if (challengedUserId && !sessionUserId) {
    await assertChallengedAccountNotBlocked(deps, challengedUserId, { ip, userAgent });
  }
  if (challengedUserId) {
    await resetTwoFactorLockout(deps.twoFactorLockout, challengedUserId);
  }
  forwardCookies(res, resHeaders);
  const userId = challengedUserId ?? (await currentUserId(deps, headers));
  if (!userId) {
    return { ...SUCCESS, trustGranted: false };
  }
  await recordVerification(deps, {
    userId,
    sessionUserId,
    input,
    trustDevice,
    meta: { ip, userAgent },
  });
  return { ...SUCCESS, trustGranted: trustDevice };
}

async function openChallenge(deps: IdentityDeps, headers: Headers, ip: ClientMeta['ip']) {
  const pendingCookie = await twoFactorPendingCookie(deps, headers);
  const sessionUserId = await currentUserId(deps, headers);
  const twoFactorKey = sessionUserId ?? pendingCookie ?? 'anonymous';
  await assertRateLimit(deps.limiter, `verify2fa:${twoFactorKey}`, VERIFY_2FA_RATE_LIMIT);

  const challengedUserId =
    sessionUserId ?? (await resolvePendingUserId(deps.twoFactorLockout, pendingCookie));
  if (challengedUserId) {
    await assertTwoFactorNotLocked(deps.twoFactorLockout, challengedUserId);
  }
  if (challengedUserId && !sessionUserId) {
    await assertCountryAllowed(deps.geoCheck, await accountRole(deps, challengedUserId), ip);
  }
  return { sessionUserId, challengedUserId };
}

async function mayTrustDevice(
  deps: IdentityDeps,
  input: Verify2faInput,
  challengedUserId: User['id'] | null | undefined,
) {
  return (
    input.trustDevice &&
    input.method !== 'backup_code' &&
    !(await requiresTwoFactorEveryLogin(deps, challengedUserId))
  );
}

async function assertSessionOfChallengedUser(
  deps: IdentityDeps,
  res: Response,
  challengedUserId: User['id'] | null | undefined,
) {
  const verification = TwoFactorVerificationResponseSchema.safeParse(
    await res
      .clone()
      .json()
      .catch(() => undefined),
  );
  if (!verification.success) {
    throw new ORPCError('UNAUTHORIZED', { message: 'Invalid two-factor challenge' });
  }
  if (!challengedUserId || verification.data.user?.id !== challengedUserId) {
    await deps.drizzle.db.delete(session).where(eq(session.token, verification.data.token));
    throw new ORPCError('UNAUTHORIZED', { message: 'Invalid two-factor challenge' });
  }
}

async function recordVerification(
  deps: IdentityDeps,
  {
    userId,
    sessionUserId,
    input,
    trustDevice,
    meta,
  }: {
    userId: User['id'];
    sessionUserId: User['id'] | null | undefined;
    input: Verify2faInput;
    trustDevice: boolean;
    meta: ClientMeta;
  },
) {
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);
  const verified = { userId, playerId, method: input.method };
  if (sessionUserId && (await completeTwoFactorEnrolment(deps, userId))) {
    deps.events.emit('identity.2fa.enabled', { ...verified, ...meta });
  }
  deps.events.emit('identity.2fa.verified', { ...verified, trustedDevice: trustDevice, ...meta });
  if (!sessionUserId) {
    deps.events.emit('identity.authentication.succeeded', { ...verified, ...meta });
  }
  if (trustDevice) {
    await rememberTrustedDevice(deps.trustedDevices, userId, meta);
  }
  await captureTimezone(deps.playerProvisioning, userId, input.timezone);
}

async function completeTwoFactorEnrolment(deps: IdentityDeps, userId: User['id']) {
  const enrolled = await deps.drizzle.db
    .update(user)
    .set({ twoFactorSetupPending: false })
    .where(and(eq(user.id, userId), eq(user.twoFactorEnabled, true)))
    .returning({ id: user.id });
  return enrolled.length > 0;
}
