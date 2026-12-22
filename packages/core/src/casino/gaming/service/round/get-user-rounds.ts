import { eq, desc } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { serializeRow } from '@openora/core/server';
import { gameRound } from '../../schema/index.js';
import type { GamingDeps } from '../shared/deps.js';

function toGameRound(record: typeof gameRound.$inferSelect) {
  return serializeRow(record, { dateFields: ['startedAt', 'endedAt'] });
}

export async function getUserRounds(deps: GamingDeps, userId: User['id']) {
  const rounds = await deps.drizzle.db
    .select()
    .from(gameRound)
    .where(eq(gameRound.userId, userId))
    .orderBy(desc(gameRound.startedAt))
    .limit(50);
  return rounds.map(toGameRound);
}
