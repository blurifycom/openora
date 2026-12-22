import { eq, sql, asc, and } from 'drizzle-orm';
import { isDeepStrictEqual } from 'node:util';
import type { DrizzleTx, DrizzleDb } from '@openora/core/server';
import { rankDirtyPatch } from '../../../shared/game-catalog.js';
import { type GameCategory, gameCategory, game, gameCategoryGame } from '../../schema/index.js';

export type MembershipDiff = {
  toAdd: string[];
  toRemove: string[];
};

export function diffMembership(
  currentIds: readonly string[],
  matchedIds: readonly string[],
): MembershipDiff {
  const current = new Set(currentIds);
  const matched = new Set(matchedIds);
  return {
    toAdd: [...matched].filter((id) => !current.has(id)),
    toRemove: [...current].filter((id) => !matched.has(id)),
  };
}

export type EvaluationSnapshot = Pick<GameCategory, 'membershipRule' | 'membershipSeq'>;

type LockedDiff =
  | { status: 'gone' }
  | { status: 'stale' }
  | { status: 'ready'; diff: MembershipDiff; matchedCount: number };

export type Applied = {
  diff: MembershipDiff;
  matchedCount: number;
  relabeledCount: number;
  evaluatedAt: Date;
};

export async function lockAndDiffMembership(
  tx: DrizzleTx,
  {
    categoryId,
    snapshot,
    matchedIds,
    toAdd,
  }: {
    categoryId: GameCategory['id'];
    snapshot: EvaluationSnapshot;
    matchedIds: readonly string[];
    toAdd: readonly string[];
  },
): Promise<LockedDiff> {
  const lockedGameIds = await lockMembershipGames(tx, toAdd);
  const [locked] = await tx
    .select({
      mode: gameCategory.membershipMode,
      rule: gameCategory.membershipRule,
      membershipSeq: gameCategory.membershipSeq,
    })
    .from(gameCategory)
    .where(eq(gameCategory.id, categoryId))
    .limit(1)
    .for('update');
  if (!locked) {
    return { status: 'gone' };
  }
  if (
    locked.mode !== 'rule' ||
    locked.membershipSeq !== snapshot.membershipSeq ||
    !isDeepStrictEqual(locked.rule, snapshot.membershipRule)
  ) {
    return { status: 'stale' };
  }
  const pendingAdd = new Set(toAdd);
  const liveMatchedIds = matchedIds.filter((id) => !pendingAdd.has(id) || lockedGameIds.has(id));
  const diff = diffMembership(await findCategoryMemberIds(tx, categoryId), liveMatchedIds);
  if (diff.toAdd.some((id) => !lockedGameIds.has(id))) {
    return { status: 'stale' };
  }
  return { status: 'ready', diff, matchedCount: liveMatchedIds.length };
}

async function lockMembershipGames(tx: DrizzleTx, gameIds: readonly string[]) {
  if (gameIds.length === 0) {
    return new Set<string>();
  }
  const rows = await tx
    .select({ id: game.id })
    .from(game)
    .where(sql`${game.id} = ANY(${sql.param([...gameIds])}::uuid[])`)
    .orderBy(asc(game.id))
    .for('key share');
  return new Set(rows.map((row) => row.id));
}

export async function applyMembershipDiff(
  tx: DrizzleTx,
  categoryId: GameCategory['id'],
  diff: MembershipDiff,
  matchedCount: number,
): Promise<Applied> {
  const changed = diff.toAdd.length > 0 || diff.toRemove.length > 0;
  const [stamped] = await tx
    .update(gameCategory)
    .set({
      membershipEvaluatedAt: sql`now()`,
      membershipAttemptedAt: sql`now()`,
      membershipLastError: null,
      updatedAt: sql`${gameCategory.updatedAt}`,
      ...(changed ? rankDirtyPatch() : {}),
    })
    .where(eq(gameCategory.id, categoryId))
    .returning({ evaluatedAt: gameCategory.membershipEvaluatedAt });
  if (diff.toRemove.length > 0) {
    await tx
      .delete(gameCategoryGame)
      .where(
        and(
          eq(gameCategoryGame.categoryId, categoryId),
          sql`${gameCategoryGame.gameId} = ANY(${sql.param(diff.toRemove)}::uuid[])`,
        ),
      );
  }
  if (diff.toAdd.length > 0) {
    await tx.execute(sql`
        INSERT INTO game_category_game (game_id, category_id, source)
        SELECT g, ${categoryId}::uuid, 'rule'
        FROM unnest(${sql.param(diff.toAdd)}::uuid[]) AS g
      `);
  }
  const relabeled = await tx
    .update(gameCategoryGame)
    .set({ source: 'rule' })
    .where(and(eq(gameCategoryGame.categoryId, categoryId), eq(gameCategoryGame.source, 'manual')))
    .returning({ gameId: gameCategoryGame.gameId });
  return {
    diff,
    matchedCount,
    relabeledCount: relabeled.length,
    evaluatedAt: stamped?.evaluatedAt ?? new Date(),
  };
}

export async function findCategoryMemberIds(
  db: DrizzleDb | DrizzleTx,
  categoryId: GameCategory['id'],
) {
  const rows = await db
    .select({ gameId: gameCategoryGame.gameId })
    .from(gameCategoryGame)
    .where(eq(gameCategoryGame.categoryId, categoryId));
  return rows.map((row) => row.gameId);
}
