import { ORPCError } from '@orpc/server';
import { eq, like } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type { Uuid, ConfirmEmailChangeInput } from '@openora/core/contracts';
import {
  type NodeHeaders,
  extractClientMeta,
  assertRateLimit,
  findOneOrThrow,
  runInAuthTransaction,
} from '@openora/core/server';
import { nodeHeadersToHeaders } from '../../../shared/headers-mapper.js';
import { user, verification } from '../../schema/index.js';
import { revokeAllSessions } from '../session/revoke-all-sessions.js';
import { authApi, SUCCESS } from '../shared/auth-api.js';
import { AUTH_SCHEMA } from '../shared/create-identity-deps.js';
import { currentUserId } from '../shared/current-user-id.js';
import type { IdentityDeps } from '../shared/deps.js';
import { ensureOk } from '../shared/ensure-ok.js';
import { forwardCookies } from '../shared/forward-cookies.js';
import { identityLogger } from '../shared/identity-logger.js';
import { revokeAllTrustedDevices } from '../device/revoke-all-trusted-devices.js';
import { EmailChangeWithoutHistoryError } from './email.errors.js';
import { VERIFY_EMAIL_RATE_LIMIT } from './verify-email.js';

const pendingEmailChangeIdentifierPattern = (userId: Uuid) => `change-email-otp-${userId}:%`;

export async function confirmEmailChange(
  deps: IdentityDeps,
  input: ConfirmEmailChangeInput,
  reqHeaders: NodeHeaders,
  resHeaders: Headers,
) {
  const headers = nodeHeadersToHeaders(reqHeaders);
  const meta = extractClientMeta(reqHeaders);
  const { ip, userAgent } = meta;
  const userId = await currentUserId(deps, headers);
  await assertRateLimit(
    deps.limiter,
    `confirm-email-change:${userId ?? 'anonymous'}`,
    VERIFY_EMAIL_RATE_LIMIT,
  );
  if (!userId) {
    throw new ORPCError('UNAUTHORIZED', { message: 'Not signed in.' });
  }
  const newEmail = input.newEmail.toLowerCase();
  await assertRateLimit(
    deps.limiter,
    `confirm-email-change-target:${userId}:${newEmail}`,
    VERIFY_EMAIL_RATE_LIMIT,
  );
  if (ip) {
    await assertRateLimit(deps.limiter, `confirm-email-change-ip:${ip}`, VERIFY_EMAIL_RATE_LIMIT);
  }
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);
  const { res, before, changedAt } = await deps.drizzle.db.transaction(async (tx) => {
    const before = findOneOrThrow(
      await tx
        .select({
          email: user.email,
          language: user.language,
          name: user.username,
          antiPhishingCode: user.antiPhishingCode,
          loginWithdrawalAlertsEnabled: user.loginWithdrawalAlertsEnabled,
        })
        .from(user)
        .where(eq(user.id, userId))
        .for('no key update'),
      new ORPCError('UNAUTHORIZED', { message: 'Not signed in.' }),
    );
    const changedAt = new Date().toISOString();
    const res = await runInAuthTransaction(tx, { auth: deps.auth, schema: AUTH_SCHEMA }, () =>
      authApi(deps).changeEmailEmailOTP({
        body: { newEmail: input.newEmail, otp: input.otp },
        headers,
        asResponse: true,
      }),
    );
    if (!res.ok) {
      const [after] = await tx.select({ email: user.email }).from(user).where(eq(user.id, userId));
      if (after?.email !== before.email) {
        throw new EmailChangeWithoutHistoryError();
      }
      return { res, before, changedAt };
    }
    await tx
      .delete(verification)
      .where(like(verification.identifier, pendingEmailChangeIdentifierPattern(userId)));
    await deps.audit.recordInTransaction(tx, {
      actorType: playerId ? 'player' : 'admin',
      actorId: playerId ?? userId,
      action: 'identity.email.changed',
      resourceType: playerId ? 'player' : 'user',
      resourceId: playerId ?? userId,
      before: { email: before.email },
      after: { email: newEmail, changedAt },
      result: 'success',
      ip,
      userAgent,
    });
    await deps.events.emitInTransaction(tx, 'identity.email.changed', {
      userId,
      playerId,
      previousEmail: before.email,
      newEmail,
      changedAt,
      ip,
      userAgent,
      auditRecorded: true,
    });
    return { res, before, changedAt };
  });
  await ensureOk(res, { genericMessage: 'Invalid or expired verification code' });
  forwardCookies(res, resHeaders);

  deps.mailDispatch
    ?.toAddress({
      email: before.email,
      locale: before.language,
      antiPhishingCode: before.antiPhishingCode,
      recipientName: before.name,
      ownerUserId: userId,
      template: {
        key: 'emailChanged',
        data: { newEmail, occurredAt: changedAt, isNewAddress: false },
      },
      idempotencyKey: `email-change-notice-old:${userId}:${randomUUID()}`,
    })
    .catch((err: unknown) =>
      identityLogger.error({ err, userId }, 'email-change notice (old address) enqueue failed'),
    );
  deps.mailDispatch
    ?.toAddress({
      email: newEmail,
      locale: before.language,
      antiPhishingCode: before.antiPhishingCode,
      recipientName: before.name,
      ownerUserId: userId,
      template: {
        key: 'emailChanged',
        data: { newEmail, occurredAt: changedAt, isNewAddress: true },
      },
      idempotencyKey: `email-change-notice-new:${userId}:${randomUUID()}`,
    })
    .catch((err: unknown) =>
      identityLogger.error({ err, userId }, 'email-change notice (new address) enqueue failed'),
    );
  await revokeAllTrustedDevices(deps.trustedDevices, userId, userId);
  await revokeAllSessions(deps.sessions, userId, userId, meta);
  if (before.loginWithdrawalAlertsEnabled) {
    await deps.drizzle.db
      .update(user)
      .set({ loginWithdrawalAlertsEnabled: false })
      .where(eq(user.id, userId));
    deps.events.emit('identity.security.login_withdrawal_alerts.updated', {
      userId,
      playerId,
      previousEnabled: true,
      enabled: false,
      ip,
      userAgent,
    });
  }
  return SUCCESS;
}
