import { ORPCError } from '@orpc/server';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import {
  MINUTE_MS,
  type SetAntiPhishingCodeInput,
  type SecurityControls,
  makeRateLimitKey,
  RATE_LIMIT_KEYS,
} from '@openora/core/contracts';
import { type NodeHeaders, extractClientMeta, assertRateLimit } from '@openora/core/server';
import { nodeHeadersToHeaders } from '../../../shared/headers-mapper.js';
import { user } from '../../schema/index.js';
import { currentUserId } from '../shared/current-user-id.js';
import type { IdentityDeps } from '../shared/deps.js';
import { identityLogger } from '../shared/identity-logger.js';
import { securityControlsFor } from './read-security-controls.js';

const ANTI_PHISHING_CODE_RATE_LIMIT = {
  limit: 5,
  windowMs: 5 * MINUTE_MS,
  onUnavailable: 'deny',
} as const;

export async function setAntiPhishingCode(
  deps: IdentityDeps,
  input: SetAntiPhishingCodeInput,
  reqHeaders: NodeHeaders,
): Promise<SecurityControls> {
  const { ip, userAgent } = extractClientMeta(reqHeaders);
  const userId = await currentUserId(deps, nodeHeadersToHeaders(reqHeaders));
  if (!userId) {
    throw new ORPCError('UNAUTHORIZED', { message: 'Not signed in.' });
  }
  const [caller] = await deps.drizzle.db
    .select({ role: user.role, email: user.email, language: user.language })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  if (caller?.role !== 'player') {
    deps.events.emit('identity.user.unauthorized_access', {
      userId,
      playerId: null,
      resource: 'identity.security.anti_phishing_code',
      action: 'set',
      ...(caller?.role ? { role: caller.role } : {}),
      ip,
      userAgent,
    });
    throw new ORPCError('FORBIDDEN', {
      message: 'Only players can set this preference.',
    });
  }
  const before = await securityControlsFor(deps, userId);
  if (before.antiPhishingCode === input.code) {
    return before;
  }
  await assertRateLimit(
    deps.limiter,
    makeRateLimitKey(RATE_LIMIT_KEYS.ANTI_PHISHING_CODE_MUTATION, userId),
    ANTI_PHISHING_CODE_RATE_LIMIT,
  );
  await deps.drizzle.db
    .update(user)
    .set({ antiPhishingCode: input.code })
    .where(eq(user.id, userId));
  deps.events.emit('identity.security.anti_phishing_code.set', {
    userId,
    playerId: await deps.identityReader.getPlayerIdByUserIdSafe(userId),
    wasAlreadySet: before.antiPhishingCode !== null,
    ip,
    userAgent,
  });
  try {
    await deps.mailDispatch?.toAddress({
      email: caller.email,
      locale: caller.language,
      ownerUserId: userId,
      template: {
        key: 'securityAntiPhishingCodeChanged',
        data: { previousAntiPhishingCode: before.antiPhishingCode },
      },
      idempotencyKey: `anti-phishing-code-changed:${userId}:${randomUUID()}`,
    });
  } catch (err) {
    identityLogger.error({ err, userId }, 'anti-phishing code change notice enqueue failed');
  }
  return { ...before, antiPhishingCode: input.code };
}
