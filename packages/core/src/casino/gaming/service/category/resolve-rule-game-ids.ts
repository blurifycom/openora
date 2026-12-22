import { eq, inArray } from 'drizzle-orm';
import {
  type GameCategoryRule,
  type GameCategoryRuleCatalog,
  type GameCategoryRuleChange,
  UuidSchema,
  GameCategoryRuleClauseSchema,
  type GameCategoryRuleClause,
} from '@openora/core/contracts';
import { mapConcurrent, foldAsync, createLogger, pageToOffset } from '@openora/core/server';
import { paramsJsonSchema } from '../../../shared/catalog-options.js';
import { providerSummaryColumns } from '../../../shared/game-catalog.js';
import {
  GAME_CATEGORY_RULE_MATCH_MAX,
  ADMIN_GAME_RULE_MATCH_MAX,
  type PreviewCategoryRuleInput,
} from '../../contract/index.js';
import { game, gameProvider } from '../../schema/index.js';
import type { GameCategoryRuleDeps } from '../shared/game-category-rule-deps.js';
import {
  GameCategoryRuleInvalidError,
  GameCategoryRuleTooBroadError,
  GameSearchRuleTooBroadError,
  GameCategoryRuleUnavailableError,
} from './category.errors.js';

const logger = createLogger('gaming');

type MatchCap = { max: number; tooBroad: (matchedCount: number) => Error };

export type GameCategoryRuleAuthorizer = (rule: GameCategoryRule) => Promise<void>;

export function isUnresolvableRuleError(err: unknown): err is Error {
  return (
    err instanceof GameCategoryRuleInvalidError || err instanceof GameCategoryRuleTooBroadError
  );
}

export function isRuleAffectedBy(
  catalog: GameCategoryRuleCatalog,
  rule: GameCategoryRule,
  change: GameCategoryRuleChange,
): boolean {
  return rule.some((clause) => {
    const definition = catalog.get(clause.key);
    if (!definition?.isAffectedBy) {
      return false;
    }
    const params = definition.paramsSchema.safeParse(clause.params);
    return params.success && definition.isAffectedBy(params.data, change);
  });
}

export function resolveRuleGameIds(
  deps: GameCategoryRuleDeps,
  rule: GameCategoryRule,
  now: Date = new Date(),
): Promise<string[]> {
  return runRulePipeline(deps, rule, now, {
    max: GAME_CATEGORY_RULE_MATCH_MAX,
    tooBroad: (matchedCount) => new GameCategoryRuleTooBroadError(matchedCount),
  });
}

export function resolveSearchRuleGameIds(
  deps: GameCategoryRuleDeps,
  rule: GameCategoryRule,
  now: Date = new Date(),
): Promise<string[]> {
  return runRulePipeline(deps, rule, now, {
    max: ADMIN_GAME_RULE_MATCH_MAX,
    tooBroad: (matchedCount) => new GameSearchRuleTooBroadError(matchedCount),
  });
}

async function resolveClause(ruleKey: string, resolve: () => Promise<unknown>) {
  try {
    return await resolve();
  } catch (err) {
    logger.warn({ err, ruleKey }, 'gaming.category.rule: resolve threw');
    throw new GameCategoryRuleUnavailableError(`${ruleKey}: the rule could not be resolved`);
  }
}

async function runRulePipeline(
  deps: GameCategoryRuleDeps,
  rule: GameCategoryRule,
  now: Date,
  cap: MatchCap,
): Promise<string[]> {
  const clauses = rule.map((clause) => bindRuleClause(deps, clause));
  const matched = await foldAsync(clauses, {
    seed: null as string[] | null,
    until: (candidateIds) => candidateIds?.length === 0,
    step: async (candidateIds, { definition, params }) => {
      const resolved: unknown = await resolveClause(definition.key, () =>
        definition.resolve({ params, candidateIds, now }),
      );
      if (!Array.isArray(resolved)) {
        throw new GameCategoryRuleInvalidError(
          `${definition.key}: the rule returned no list of game ids`,
        );
      }
      const allowed: ReadonlySet<string> | null = candidateIds ? new Set(candidateIds) : null;
      const ids = resolved
        .filter((id): id is string => UuidSchema.safeParse(id).success)
        .map((id) => id.toLowerCase());
      const narrowed = [...new Set(ids)].filter((id) => allowed === null || allowed.has(id));
      if (narrowed.length > cap.max) {
        throw cap.tooBroad(narrowed.length);
      }
      return narrowed;
    },
  });
  return matched ?? [];
}

export async function normalizeCategoryRule(
  deps: GameCategoryRuleDeps,
  rule: GameCategoryRule,
): Promise<GameCategoryRule> {
  return mapConcurrent(rule, 1, async (clause) => {
    const { definition, params } = bindRuleClause(deps, clause);
    const issue = await validateRuleClause(clause.key, () => definition.validate?.(params));
    if (issue) {
      throw new GameCategoryRuleInvalidError(`${clause.key}: ${issue}`);
    }
    const stored = GameCategoryRuleClauseSchema.safeParse({ key: clause.key, params });
    if (!stored.success) {
      throw new GameCategoryRuleInvalidError(`${clause.key}: params must be plain JSON`);
    }
    return stored.data;
  });
}

export async function previewCategoryRule(
  deps: GameCategoryRuleDeps,
  { rule, page, limit }: PreviewCategoryRuleInput,
) {
  const matchedIds = await resolveRuleGameIds(deps, rule);
  const offset = pageToOffset(page, limit);
  const pageIds = matchedIds.slice(offset, offset + limit);
  const rows =
    pageIds.length > 0
      ? await deps.drizzle.db
          .select({
            id: game.id,
            name: game.name,
            slug: game.slug,
            thumbnailUrl: game.thumbnailUrl,
            customThumbnailUrl: game.customThumbnailUrl,
            isActive: game.isActive,
            provider: providerSummaryColumns,
          })
          .from(game)
          .innerJoin(gameProvider, eq(game.providerId, gameProvider.id))
          .where(inArray(game.id, pageIds))
      : [];
  const byId = new Map(rows.map((row) => [row.id, row]));
  return {
    items: pageIds.flatMap((id) => byId.get(id) ?? []),
    total: matchedIds.length,
    page,
    limit,
  };
}

export function isCategoryRuleAffected(
  deps: GameCategoryRuleDeps,
  rule: GameCategoryRule,
  change: GameCategoryRuleChange,
): boolean {
  return isRuleAffectedBy(deps.ruleCatalog, rule, change);
}

export function ruleExposesReporting(deps: GameCategoryRuleDeps, rule: GameCategoryRule): boolean {
  return rule.some((clause) => deps.ruleCatalog.get(clause.key)?.exposesReporting === true);
}

export function listCategoryRuleOptions(deps: GameCategoryRuleDeps) {
  return deps.ruleCatalog.list().map((definition) => ({
    key: definition.key,
    exposesReporting: definition.exposesReporting === true,
    paramsJsonSchema: paramsJsonSchema(definition.paramsSchema),
  }));
}

function bindRuleClause(deps: GameCategoryRuleDeps, clause: GameCategoryRuleClause) {
  const definition = deps.ruleCatalog.get(clause.key);
  if (!definition) {
    throw new GameCategoryRuleInvalidError(`Unknown rule key: ${clause.key}`);
  }
  const parsed = definition.paramsSchema.safeParse(clause.params);
  if (!parsed.success) {
    throw new GameCategoryRuleInvalidError(
      `${clause.key}: ${parsed.error.issues.map((issue) => issue.message).join('; ')}`,
    );
  }
  return { definition, params: parsed.data };
}

async function validateRuleClause(
  ruleKey: string,
  validate: () => Promise<string | null> | undefined,
) {
  try {
    return await validate();
  } catch (err) {
    logger.warn({ err, ruleKey }, 'gaming.category.rule: validate threw');
    throw new GameCategoryRuleUnavailableError(`${ruleKey}: the rule could not be validated`);
  }
}
