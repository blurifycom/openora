import { type DrizzleTx } from '@openora/core/server';
import { eq, and, ne, sql } from 'drizzle-orm';
import { isDeepStrictEqual } from 'node:util';
import type { GameCategoryRule } from '@openora/core/contracts';
import { findOneOrThrow, isUniqueConstraintViolation } from '@openora/core/server';
import { type CatalogActor, rankDirtyPatch } from '../../../shared/game-catalog.js';
import type { UpdateCategoryInput } from '../../contract/index.js';
import { gameCategory, gameCategoryGame } from '../../schema/index.js';
import { enqueueGameCategoryRank } from './sweep-game-category-ranks.js';
import type { GameCategoryDeps, RuleAuthorization } from '../shared/deps.js';
import { GameCategoryNotFoundError } from '../shared/shared.errors.js';
import {
  GameCategoryUpdateContendedError,
  GameCategorySlugTakenError,
  GameCategoryRuleRequiredError,
} from './category.errors.js';
import { categorySnapshot, toCategoryDetail } from './category.mappers.js';
import { evaluateCategoryAfterWrite } from './create-game-category.js';
import { lockCategoryRow } from './reorder-category-games.js';
import { normalizeCategoryRule, type GameCategoryRuleAuthorizer } from './resolve-rule-game-ids.js';
import { resolveSortPatch } from './resolve-sort-patch.js';

const MAX_UPDATE_ATTEMPTS = 3;

export async function updateGameCategory(
  deps: GameCategoryDeps,
  {
    id,
    actorId,
    ip,
    userAgent,
    sortKey,
    sortDirection,
    sortParams,
    membershipMode,
    membershipRule,
    authorizeRule,
    ...patchInput
  }: UpdateCategoryInput & CatalogActor & RuleAuthorization,
) {
  const scalarPatch: Partial<typeof gameCategory.$inferInsert> = { ...patchInput };
  const hasScalarChanges = Object.values(scalarPatch).some((value) => value !== undefined);
  const wantsSortChange =
    sortKey !== undefined || sortDirection !== undefined || sortParams !== undefined;

  for (const _attempt of Array.from({ length: MAX_UPDATE_ATTEMPTS })) {
    const normalized = await normalizeMembershipPatch(deps, id, {
      membershipMode,
      membershipRule,
      authorizeRule,
    });
    const outcome = await applyCategoryUpdate(deps, {
      id,
      scalarPatch,
      hasScalarChanges,
      sort: wantsSortChange ? { sortKey, sortDirection, sortParams } : null,
      membershipMode,
      membershipRule,
      normalized,
      actor: { actorId, ip, userAgent },
    });
    if (outcome === 'stale') {
      continue;
    }
    return finishCategoryUpdate(deps, id, outcome, { actorId, ip, userAgent, authorizeRule });
  }
  throw new GameCategoryUpdateContendedError();
}

async function normalizeMembershipPatch(
  deps: GameCategoryDeps,
  id: string,
  {
    membershipMode,
    membershipRule,
    authorizeRule,
  }: Pick<UpdateCategoryInput, 'membershipMode' | 'membershipRule'> & RuleAuthorization,
) {
  if (membershipMode === undefined && membershipRule === undefined) {
    return null;
  }
  const existing = findOneOrThrow(
    await deps.drizzle.db
      .select({ mode: gameCategory.membershipMode, rule: gameCategory.membershipRule })
      .from(gameCategory)
      .where(eq(gameCategory.id, id))
      .limit(1),
    new GameCategoryNotFoundError(id),
  );
  const input = membershipRule ?? existing.rule;
  const switchesToRule = membershipMode === 'rule' && existing.mode !== 'rule';
  if (input === null || (membershipRule === undefined && !switchesToRule)) {
    return null;
  }
  if (authorizeRule) {
    await authorizeRule(input);
  }
  return { input, rule: await normalizeCategoryRule(deps.rules, input) };
}

async function assertCategorySlugFree(tx: DrizzleTx, slug: string, id: string) {
  const [clash] = await tx
    .select({ id: gameCategory.id })
    .from(gameCategory)
    .where(and(eq(gameCategory.slug, slug), ne(gameCategory.id, id)))
    .limit(1);
  if (clash) {
    throw new GameCategorySlugTakenError();
  }
}

function planMembership(
  existing: typeof gameCategory.$inferSelect,
  {
    membershipMode,
    membershipRule,
    normalized,
  }: {
    membershipMode: UpdateCategoryInput['membershipMode'];
    membershipRule: UpdateCategoryInput['membershipRule'];
    normalized: { input: GameCategoryRule; rule: GameCategoryRule } | null;
  },
) {
  const nextMode = membershipMode ?? existing.membershipMode;
  const modeChanged = nextMode !== existing.membershipMode;
  const candidateRule = membershipRule ?? existing.membershipRule;
  if (nextMode === 'rule' && !candidateRule) {
    throw new GameCategoryRuleRequiredError();
  }
  const needsCheck =
    candidateRule !== null &&
    (membershipRule !== undefined || (modeChanged && nextMode === 'rule'));
  if (needsCheck && !(normalized && isDeepStrictEqual(normalized.input, candidateRule))) {
    return 'stale' as const;
  }
  const nextRule = needsCheck && normalized ? normalized.rule : candidateRule;
  const ruleChanged = !isDeepStrictEqual(nextRule, existing.membershipRule);
  const membershipChanged = modeChanged || ruleChanged;
  return { nextMode, nextRule, modeChanged, membershipChanged };
}

async function writeCategoryChanges(
  tx: DrizzleTx,
  id: string,
  {
    scalarPatch,
    sortPatch,
    membership: { nextMode, nextRule, modeChanged, membershipChanged },
  }: {
    scalarPatch: Partial<typeof gameCategory.$inferInsert>;
    sortPatch: ReturnType<typeof resolveSortPatch> | { changed: boolean; patch: object };
    membership: Exclude<ReturnType<typeof planMembership>, 'stale'>;
  },
) {
  if (modeChanged && nextMode === 'manual') {
    await tx
      .update(gameCategoryGame)
      .set({ source: 'manual' })
      .where(eq(gameCategoryGame.categoryId, id));
  }
  const patch = {
    ...scalarPatch,
    ...sortPatch.patch,
    ...(sortPatch.changed ? rankDirtyPatch() : {}),
    ...(membershipChanged
      ? {
          membershipMode: nextMode,
          membershipRule: nextRule,
          membershipSeq: sql`${gameCategory.membershipSeq} + 1`,
        }
      : {}),
    ...(modeChanged && nextMode === 'manual'
      ? { membershipAttemptedAt: null, membershipLastError: null }
      : {}),
  };
  return findOneOrThrow(
    await tx.update(gameCategory).set(patch).where(eq(gameCategory.id, id)).returning(),
    new GameCategoryNotFoundError(id),
  );
}

async function applyCategoryUpdate(
  deps: GameCategoryDeps,
  {
    id,
    scalarPatch,
    hasScalarChanges,
    sort,
    membershipMode,
    membershipRule,
    normalized,
    actor,
  }: {
    id: string;
    scalarPatch: Partial<typeof gameCategory.$inferInsert>;
    hasScalarChanges: boolean;
    sort: Pick<UpdateCategoryInput, 'sortKey' | 'sortDirection' | 'sortParams'> | null;
    membershipMode: UpdateCategoryInput['membershipMode'];
    membershipRule: UpdateCategoryInput['membershipRule'];
    normalized: { input: GameCategoryRule; rule: GameCategoryRule } | null;
    actor: CatalogActor;
  },
) {
  return deps.drizzle.db
    .transaction(async (tx) => {
      const existing = await lockCategoryRow(tx, id);
      if (scalarPatch.slug !== undefined && scalarPatch.slug !== existing.slug) {
        await assertCategorySlugFree(tx, scalarPatch.slug, id);
      }

      const sortPatch = sort
        ? resolveSortPatch(deps.sorts, existing, sort)
        : { changed: false, patch: {} };

      const membership = planMembership(existing, { membershipMode, membershipRule, normalized });
      if (membership === 'stale') {
        return membership;
      }
      const { nextMode, membershipChanged } = membership;

      const hasChanges = hasScalarChanges || sortPatch.changed || membershipChanged;
      if (!hasChanges) {
        return {
          changed: false as const,
          sortChanged: false,
          needsEvaluation: false,
          after: existing,
        };
      }
      const updated = await writeCategoryChanges(tx, id, {
        scalarPatch,
        sortPatch,
        membership,
      });
      await deps.events.emitInTransaction(tx, 'gaming.category.updated', {
        categoryId: id,
        actorId: actor.actorId,
        before: categorySnapshot(existing),
        after: categorySnapshot(updated),
        ip: actor.ip ?? null,
        userAgent: actor.userAgent ?? null,
      });
      return {
        changed: true as const,
        sortChanged: sortPatch.changed,
        needsEvaluation: membershipChanged && nextMode === 'rule',
        after: updated,
      };
    })
    .catch((error: unknown) => {
      if (isUniqueConstraintViolation(error)) {
        throw new GameCategorySlugTakenError();
      }
      throw error;
    });
}

async function finishCategoryUpdate(
  deps: GameCategoryDeps,
  id: string,
  outcome: Exclude<Awaited<ReturnType<typeof applyCategoryUpdate>>, 'stale'>,
  {
    actorId,
    ip,
    userAgent,
    authorizeRule,
  }: CatalogActor & { authorizeRule: GameCategoryRuleAuthorizer | undefined },
) {
  if (!outcome.changed) {
    return toCategoryDetail(outcome.after);
  }
  if (outcome.sortChanged) {
    enqueueGameCategoryRank(deps.jobQueue, id);
  }
  if (outcome.needsEvaluation) {
    return evaluateCategoryAfterWrite(deps, id, { actorId, ip, userAgent }, authorizeRule);
  }
  return toCategoryDetail(outcome.after);
}
