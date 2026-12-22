import { eq } from 'drizzle-orm';
import type { User, ClientMeta } from '@openora/core/contracts';
import { findOneOrThrow } from '@openora/core/server';
import { user } from '../../schema/index.js';
import { authApi, SUCCESS } from '../shared/auth-api.js';
import type { IdentityDeps } from '../shared/deps.js';
import { identityLogger } from '../shared/identity-logger.js';
import { UserNotFoundError } from '../shared/shared.errors.js';
import { adminPasswordResetMarkerKey } from './is-admin-password-reset.js';

export async function adminRequestPasswordReset(
  deps: IdentityDeps,
  userId: User['id'],
  actorId: User['id'],
  meta?: ClientMeta,
) {
  const existingUser = findOneOrThrow(
    await deps.drizzle.db
      .select({ id: user.id, email: user.email })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1),
    new UserNotFoundError(userId),
  );
  const email = existingUser.email.toLowerCase();

  try {
    await deps.cache?.set(adminPasswordResetMarkerKey(email), true, { ttlMs: 120_000 });
  } catch (err) {
    identityLogger.warn({ email, err }, 'admin password reset marker cache write failed');
  }

  await authApi(deps)
    .requestPasswordResetEmailOTP({
      body: { email },
      headers: new Headers(),
      asResponse: true,
    })
    .catch(() => undefined);

  deps.events.emit('identity.password.admin_reset_requested', {
    userId,
    email,
    actorId,
    ip: meta?.ip ?? null,
    userAgent: meta?.userAgent ?? null,
  });

  return SUCCESS;
}
