import { eq, asc, count, and, or, ilike } from 'drizzle-orm';
import {
  createLogger,
  pageToOffset,
  likeContains,
  findOneOrThrow,
  isUniqueConstraintViolation,
} from '@openora/core/server';
import {
  categorySummaryColumns,
  toCategorySummary,
  type CatalogActor,
} from '../../../shared/game-catalog.js';
import {
  type CreateCategoryInput,
  type GameCategoriesInput,
  type GameCategories,
  GAME_CATEGORIES_MAX,
} from '../../contract/index.js';
import { gameCategory, gameCategoryGame } from '../../schema/index.js';
import type { GameCategoryDeps, RuleAuthorization, GamesFindDeps } from '../shared/deps.js';
import { GameCategoryNotFoundError } from '../shared/shared.errors.js';
import { GameCategoryRuleRequiredError, GameCategorySlugTakenError } from './category.errors.js';
import { toCategoryDetail, categorySnapshot } from './category.mappers.js';
import { normalizeCategoryRule, type GameCategoryRuleAuthorizer } from './resolve-rule-game-ids.js';

export async function findGameCategories(
  deps: GamesFindDeps,
  { active }: GameCategoriesInput,
): Promise<GameCategories> {
  const rows = await deps.drizzle.db
    .select({
      gameCategoryId: gameCategory.id,
      slug: gameCategory.slug,
      name: gameCategory.name,
      isActive: gameCategory.isActive,
      membershipMode: gameCategory.membershipMode,
      sortOrder: gameCategory.sortOrder,
      gameCount: count(gameCategoryGame.id),
    })
    .from(gameCategory)
    .leftJoin(gameCategoryGame, eq(gameCategoryGame.categoryId, gameCategory.id))
    .where(active === undefined ? undefined : eq(gameCategory.isActive, active))
    .groupBy(gameCategory.id)
    .orderBy(asc(gameCategory.sortOrder), asc(gameCategory.name), asc(gameCategory.id))
    .limit(GAME_CATEGORIES_MAX + 1);
  return {
    categories: rows.slice(0, GAME_CATEGORIES_MAX),
    truncated: rows.length > GAME_CATEGORIES_MAX,
  };
}

const logger = createLogger('gaming');

export async function listActiveGameCategories(
  deps: GameCategoryDeps,
  { page, limit }: { page: number; limit: number },
) {
  const where = eq(gameCategory.isActive, true);
  const [rows, [{ n }]] = await Promise.all([
    deps.drizzle.db
      .select(categorySummaryColumns)
      .from(gameCategory)
      .where(where)
      .orderBy(asc(gameCategory.sortOrder), asc(gameCategory.name), asc(gameCategory.slug))
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    deps.drizzle.db.select({ n: count() }).from(gameCategory).where(where),
  ]);
  return {
    items: rows.map((row) => ({ ...row, translations: row.translations ?? {} })),
    total: Number(n),
    page,
    limit,
  };
}

export async function listGameCategoriesAdmin(
  deps: GameCategoryDeps,
  {
    page,
    limit,
    q,
    isActive,
  }: {
    page: number;
    limit: number;
    q?: string;
    isActive?: boolean;
  },
) {
  const where = and(
    q
      ? or(ilike(gameCategory.name, likeContains(q)), ilike(gameCategory.slug, likeContains(q)))
      : undefined,
    isActive === undefined ? undefined : eq(gameCategory.isActive, isActive),
  );
  const [rows, [{ n }]] = await Promise.all([
    deps.drizzle.db
      .select()
      .from(gameCategory)
      .where(where)
      .orderBy(asc(gameCategory.sortOrder), asc(gameCategory.name))
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    deps.drizzle.db.select({ n: count() }).from(gameCategory).where(where),
  ]);
  return { items: rows.map(toCategoryDetail), total: Number(n), page, limit };
}

export async function getGameCategory(deps: GameCategoryDeps, id: string) {
  const record = findOneOrThrow(
    await deps.drizzle.db.select().from(gameCategory).where(eq(gameCategory.id, id)).limit(1),
    new GameCategoryNotFoundError(id),
  );
  return toCategoryDetail(record);
}

export async function getActiveGameCategoryBySlug(deps: GameCategoryDeps, slug: string) {
  const record = findOneOrThrow(
    await deps.drizzle.db
      .select()
      .from(gameCategory)
      .where(and(eq(gameCategory.slug, slug), eq(gameCategory.isActive, true)))
      .limit(1),
    new GameCategoryNotFoundError(slug),
  );
  return toCategorySummary(record);
}

export async function createGameCategory(
  deps: GameCategoryDeps,
  {
    slug,
    name,
    translations,
    icon,
    sortOrder,
    membershipMode,
    membershipRule,
    actorId,
    ip,
    userAgent,
    authorizeRule,
  }: CreateCategoryInput & CatalogActor & RuleAuthorization,
) {
  if (membershipMode === 'rule' && membershipRule === undefined) {
    throw new GameCategoryRuleRequiredError();
  }
  if (membershipRule && authorizeRule) {
    await authorizeRule(membershipRule);
  }
  const rule = membershipRule ? await normalizeCategoryRule(deps.rules, membershipRule) : null;
  let record: typeof gameCategory.$inferSelect;
  try {
    record = await deps.drizzle.db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ id: gameCategory.id })
        .from(gameCategory)
        .where(eq(gameCategory.slug, slug))
        .limit(1);
      if (existing) {
        throw new GameCategorySlugTakenError();
      }
      const [created] = await tx
        .insert(gameCategory)
        .values({
          slug,
          name,
          translations: translations ?? {},
          icon: icon ?? null,
          sortOrder: sortOrder ?? 0,
          membershipMode: membershipMode ?? 'manual',
          membershipRule: rule,
        })
        .returning();
      await deps.events.emitInTransaction(tx, 'gaming.category.created', {
        categoryId: created.id,
        ...categorySnapshot(created),
        actorId,
        ip: ip ?? null,
        userAgent: userAgent ?? null,
      });
      return created;
    });
  } catch (error) {
    if (isUniqueConstraintViolation(error)) {
      throw new GameCategorySlugTakenError();
    }
    throw error;
  }
  if (record.membershipMode === 'rule') {
    return evaluateCategoryAfterWrite(deps, record.id, { actorId, ip, userAgent }, authorizeRule);
  }
  return toCategoryDetail(record);
}

export async function evaluateCategoryAfterWrite(
  deps: GameCategoryDeps,
  id: string,
  actor: CatalogActor,
  authorizeRule: GameCategoryRuleAuthorizer | undefined,
) {
  try {
    await deps.membership.evaluate({ categoryId: id, trigger: 'admin', actor, authorizeRule });
  } catch (err) {
    logger.error({ err, categoryId: id }, 'gaming.category.membership: evaluation failed');
  }
  return getGameCategory(deps, id);
}
