import { eq, sql } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { type SportsbookSessionRow, sportsbookSession } from '../../schema/index.js';
import { logger } from './logger.js';
import type { SportsbookSessionDeps } from './session.types.js';

async function sendRevoke(
  revoke: NonNullable<NonNullable<SportsbookSessionDeps['provider']>['revokeSession']>,
  input: { sessionId: SportsbookSessionRow['id']; userId: User['id'] },
) {
  try {
    await revoke(input);
    return true;
  } catch (err) {
    logger.warn({ err, sessionId: input.sessionId }, 'sportsbook: provider session revoke failed');
    return false;
  }
}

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
  const sent = await sendRevoke(revoke, { sessionId, userId });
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
