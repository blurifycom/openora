import { and, eq, isNull } from 'drizzle-orm';
import type { DrizzleDb, DrizzleTx } from '@openora/core/server';
import { type GameRoundRow, gameRound } from '../../schema/index.js';

export async function markLaunchHandled(
  db: DrizzleDb | DrizzleTx,
  roundId: GameRoundRow['id'],
): Promise<{ marked: boolean }> {
  const marked = await db
    .update(gameRound)
    .set({ launchHandledAt: new Date() })
    .where(
      and(
        eq(gameRound.id, roundId),
        eq(gameRound.status, 'active'),
        isNull(gameRound.launchHandledAt),
      ),
    )
    .returning({ id: gameRound.id });
  return { marked: marked.length > 0 };
}
