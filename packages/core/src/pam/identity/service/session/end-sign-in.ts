import { sql, and, eq } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { type Session, session } from '../../schema/index.js';
import type { SessionDeps } from './session.types.js';

export async function endSignIn(
  deps: SessionDeps,
  userId: User['id'],
  id: Session['id'],
): Promise<{ id: Session['id'] }[]> {
  return deps.drizzle.db.transaction(async (tx) => {
    const ended = await tx
      .update(session)
      .set({ expiresAt: sql`now()`, updatedAt: session.updatedAt })
      .where(and(eq(session.id, id), eq(session.userId, userId)))
      .returning({ id: session.id });
    if (ended.length > 0) {
      await signInsEnded(deps, tx, userId);
    }
    return ended;
  });
}

export async function signInsEnded(
  deps: SessionDeps,
  tx: DrizzleTx,
  userId: User['id'],
): Promise<void> {
  await deps.sessionLimitClock?.signInsEnded(tx, userId);
}
