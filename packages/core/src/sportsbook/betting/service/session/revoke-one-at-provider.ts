import { eq, sql } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { type SportsbookSessionRow, sportsbookSession } from '../../schema/index.js';
import { logger } from './logger.js';
import type { SportsbookSessionDeps } from './session.types.js';

export async function revokeOneAtProvider(
  deps: SportsbookSessionDeps,
  userId: User['id'],
  sessionId: SportsbookSessionRow['id'],
) {
  const revoke = deps.provider?.revokeSession?.bind(deps.provider);
  if (!revoke) {
    return true;
  }
  const [session] = await deps.drizzle.db
    .select({ openedAt: sportsbookSession.providerOpenedAt })
    .from(sportsbookSession)
    .where(eq(sportsbookSession.id, sessionId));
  let sent = true;
  try {
    await revoke({ sessionId, userId });
  } catch (err) {
    logger.warn({ err, sessionId }, 'sportsbook: provider session revoke failed');
    sent = false;
  }
  const acknowledged = sent && Boolean(session?.openedAt);
  await deps.drizzle.db
    .update(sportsbookSession)
    .set({
      providerRevokeAttemptedAt: sql`now()`,
      ...(acknowledged ? { providerRevokedAt: sql`now()` } : {}),
    })
    .where(eq(sportsbookSession.id, sessionId));
  return acknowledged;
}
