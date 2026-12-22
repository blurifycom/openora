import { and, eq, isNull, gt } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { type SportsbookSessionRow, sportsbookSession } from '../../schema/index.js';

export async function revokeLiveSessions(
  tx: DrizzleTx,
  userId: User['id'],
  sessionId?: SportsbookSessionRow['id'],
): Promise<SportsbookSessionRow['id'][]> {
  const rows = await tx
    .update(sportsbookSession)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(sportsbookSession.userId, userId),
        sessionId ? eq(sportsbookSession.id, sessionId) : undefined,
        isNull(sportsbookSession.revokedAt),
        gt(sportsbookSession.expiresAt, new Date()),
      ),
    )
    .returning({ id: sportsbookSession.id });
  return rows.map((r) => r.id);
}
