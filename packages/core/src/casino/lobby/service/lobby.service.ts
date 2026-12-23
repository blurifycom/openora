import { randomUUID } from 'node:crypto';
import { and, asc, count, eq, ilike, inArray, notInArray, sql } from 'drizzle-orm';
import {
  cached,
  createDomainError,
  createLogger,
  findOneOrThrow,
  invalidate,
  mapConcurrent,
  likeContains,
  makeNotFoundError,
  pageToOffset,
  serializeRow,
  withAdvisoryXactLock,
  type DrizzleDb,
  type DrizzleService,
  type DrizzleTx,
  type EventBus,
} from '@openora/core/server';
import { DEFAULT_LOBBY_LAYOUT_KEY, LobbySectionDataSchema } from '@openora/core/contracts';
import type {
  CacheAdapter,
  ClientMeta,
  LobbyLayoutKey,
  LobbySectionCatalog,
  LobbySectionConfig,
  LobbySectionData,
  LobbySectionDefinition,
  LobbySectionDefinitionInput,
  LobbySectionType,
  LobbySectionValidationResult,
  User,
} from '@openora/core/contracts';
import type {
  LobbyAdminLayout,
  LobbyAdminSection,
  LobbyCategoryInput,
  LobbyResolvedSection,
  ReplaceLobbyLayoutInput,
} from '../contract/index.js';
import {
  featuredSlot,
  lobbyCategory,
  lobbyCategoryGame,
  lobbyLayout,
  lobbySection,
  type LobbySection,
} from '../schema/index.js';
import {
  game,
  gameProvider,
  type GameCategory,
  type GameTag,
} from '@openora/core/casino/schema/gaming';
import {
  categoriesByGameIds,
  playableGameCondition,
  tagsByGameIds,
  toCategorySummary,
  toGameTagSummary,
} from '../../shared/game-catalog.js';
import {
  cachedCatalog,
  cachedCatalogSearch,
  normalizeSearchTerm,
} from '../../shared/catalog-cache.js';

export const LobbySectionNotFoundError = makeNotFoundError('LobbySection');
export const LobbyCategoryNotFoundError = createDomainError(
  'LobbyCategoryNotFoundError',
  (slug: string) => `Lobby category not found: ${slug}`,
);
export const LobbySectionFieldError = createDomainError<[message: string]>(
  'LobbySectionFieldError',
  (message) => message,
);
export const LobbyLayoutVersionConflictError = createDomainError<
  [expectedVersion: number, actualVersion: number]
>(
  'LobbyLayoutVersionConflictError',
  (expectedVersion, actualVersion) =>
    `Lobby layout version ${expectedVersion} is stale; current version is ${actualVersion}`,
);

type Actor = {
  actorId?: User['id'];
} & ClientMeta;

type ReplaceLayoutInput = ReplaceLobbyLayoutInput & Actor;

type PreparedLayoutSection = {
  id: string;
  isNew: boolean;
  type: LobbySectionType;
  config: LobbySectionConfig;
  isEnabled: boolean;
  sortOrder: number;
};

const logger = createLogger('lobby');

const LOBBY_CACHE_TTL_MS = 30_000;
const SECTION_OPERATION_CONCURRENCY = 5;
const SEARCH_RESULTS_MAX = 50;
const CATEGORIES_CACHE_KEY = 'lobby:categories';
const FEATURED_CACHE_KEY = 'lobby:featured:v2';

const layoutLockKey = (layoutKey: LobbyLayoutKey) => `lobby:layout-lock:${layoutKey}`;
const layoutCacheKey = (layoutKey: LobbyLayoutKey) => `lobby:layout:${layoutKey}`;

const categoryGamesCacheKey = ({ slug, page, limit }: LobbyCategoryInput) =>
  `lobby-category:${slug}:${page}:${limit}`;

type CatalogRow = {
  game: typeof game.$inferSelect;
  provider: typeof gameProvider.$inferSelect;
};

function toGameSummary(row: CatalogRow & { categories: GameCategory[]; tags: GameTag[] }) {
  return {
    id: row.game.id,
    name: row.game.name,
    slug: row.game.slug,
    provider: {
      id: row.provider.id,
      slug: row.provider.slug,
      name: row.provider.name,
      logoUrl: row.provider.logoUrl,
      customLogoUrl: row.provider.customLogoUrl,
    },
    categories: row.categories.map(toCategorySummary),
    tags: row.tags.map(toGameTagSummary),
    thumbnailUrl: row.game.thumbnailUrl,
    customThumbnailUrl: row.game.customThumbnailUrl,
  };
}

export class LobbyService {
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly events: EventBus,
    private readonly sectionCatalog: LobbySectionCatalog,
    private readonly cache?: CacheAdapter,
  ) {}

  async getLayout(layoutKey: LobbyLayoutKey = DEFAULT_LOBBY_LAYOUT_KEY) {
    return cached(this.cache, layoutCacheKey(layoutKey), LOBBY_CACHE_TTL_MS, () =>
      this.loadLayout(layoutKey),
    );
  }

  async listCategories() {
    return cached(this.cache, CATEGORIES_CACHE_KEY, LOBBY_CACHE_TTL_MS, async () => {
      const db = this.drizzle.db;
      const [categories, counts] = await Promise.all([
        db.select().from(lobbyCategory).orderBy(asc(lobbyCategory.sortOrder)),
        db
          .select({ categoryId: lobbyCategoryGame.categoryId, n: count() })
          .from(lobbyCategoryGame)
          .innerJoin(game, eq(lobbyCategoryGame.gameId, game.id))
          .innerJoin(gameProvider, eq(game.providerId, gameProvider.id))
          .where(playableGameCondition())
          .groupBy(lobbyCategoryGame.categoryId),
      ]);

      const countMap = new Map(counts.map((row) => [row.categoryId, Number(row.n)]));

      return categories.map((category) => ({
        id: category.id,
        name: category.name,
        slug: category.slug,
        sortOrder: category.sortOrder,
        gameCount: countMap.get(category.id) ?? 0,
      }));
    });
  }

  async getCategoryGames(input: LobbyCategoryInput) {
    return cachedCatalog(this.cache, categoryGamesCacheKey(input), () =>
      this.loadCategoryGames(input),
    );
  }

  async getFeatured() {
    return cached(this.cache, FEATURED_CACHE_KEY, LOBBY_CACHE_TTL_MS, async () => {
      const db = this.drizzle.db;
      const slots = await db
        .select()
        .from(featuredSlot)
        .where(eq(featuredSlot.isActive, true))
        .orderBy(asc(featuredSlot.placement), asc(featuredSlot.sortOrder));
      const gameIds = [...new Set(slots.map((slot) => slot.gameId))];
      const games =
        gameIds.length > 0
          ? await db
              .select({ game })
              .from(game)
              .innerJoin(gameProvider, eq(game.providerId, gameProvider.id))
              .where(and(inArray(game.id, gameIds), playableGameCondition()))
          : [];

      const gameMap = new Map(games.map(({ game: row }) => [row.id, row]));

      return slots.flatMap((slot) => {
        const g = gameMap.get(slot.gameId);
        return g
          ? [
              {
                id: slot.id,
                title: slot.title,
                gameId: slot.gameId,
                gameName: g.name,
                thumbnailUrl: g.thumbnailUrl,
                customThumbnailUrl: g.customThumbnailUrl,
                placement: slot.placement,
                sortOrder: slot.sortOrder,
              },
            ]
          : [];
      });
    });
  }

  async search(query: string) {
    const q = normalizeSearchTerm(query);
    return cachedCatalogSearch(this.cache, 'lobby', { q }, () => this.loadSearch(q));
  }

  async getAdminLayout(
    layoutKey: LobbyLayoutKey = DEFAULT_LOBBY_LAYOUT_KEY,
  ): Promise<LobbyAdminLayout> {
    return this.drizzle.db.transaction(
      async (tx) => {
        const [layout] = await tx
          .select({ version: lobbyLayout.version })
          .from(lobbyLayout)
          .where(eq(lobbyLayout.layoutKey, layoutKey));

        return {
          version: layout?.version ?? 0,
          sections: await this.loadAdminSections(tx, layoutKey),
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  async replaceLayout(input: ReplaceLayoutInput): Promise<LobbyAdminLayout> {
    const { actorId, ip, userAgent, layoutKey = DEFAULT_LOBBY_LAYOUT_KEY } = input;

    this.assertUniqueSectionIds(input.sections.flatMap((section) => section.id ?? []));

    const preparedSections = input.sections.map((section, sortOrder) => {
      const definition = this.requireDefinition(section.type);

      return {
        id: section.id ?? randomUUID(),
        isNew: section.id === undefined,
        type: section.type,
        config: this.parseConfig(definition, section.config),
        isEnabled: section.isEnabled,
        sortOrder,
      };
    });
    await this.validateSections(preparedSections);

    const after = await this.drizzle.db.transaction((tx) =>
      withAdvisoryXactLock(tx, layoutLockKey(layoutKey), async () => {
        await tx
          .insert(lobbyLayout)
          .values({ layoutKey })
          .onConflictDoNothing({ target: lobbyLayout.layoutKey });

        const [layout] = await tx
          .select()
          .from(lobbyLayout)
          .where(eq(lobbyLayout.layoutKey, layoutKey))
          .for('update');

        if (!layout) {
          throw new Error('Lobby layout row missing after upsert');
        }

        if (layout.version !== input.version) {
          throw new LobbyLayoutVersionConflictError(input.version, layout.version);
        }

        const before = {
          version: layout.version,
          sections: await this.loadAdminSections(tx, layoutKey),
        };
        this.assertExistingSectionIds(before.sections, preparedSections);
        await this.replaceSections(tx, layoutKey, preparedSections);

        const nextVersion = layout.version + 1;
        await tx
          .update(lobbyLayout)
          .set({ version: nextVersion })
          .where(eq(lobbyLayout.id, layout.id));
        const after = {
          version: nextVersion,
          sections: await this.loadAdminSections(tx, layoutKey),
        };
        await this.events.emitInTransaction(tx, 'lobby.layout.updated', {
          actorId,
          layoutKey,
          ip: ip ?? null,
          userAgent: userAgent ?? null,
          before,
          after,
        });
        return after;
      }),
    );

    await invalidate(this.cache, layoutCacheKey(layoutKey));

    return after;
  }

  private async loadCategoryGames({ slug, page, limit }: LobbyCategoryInput) {
    const db = this.drizzle.replica;
    const category = findOneOrThrow(
      await db.select().from(lobbyCategory).where(eq(lobbyCategory.slug, slug)),
      new LobbyCategoryNotFoundError(slug),
    );
    const listed = and(eq(lobbyCategoryGame.categoryId, category.id), playableGameCondition());
    const [rows, [{ n }]] = await Promise.all([
      db
        .select({ game, provider: gameProvider })
        .from(lobbyCategoryGame)
        .innerJoin(game, eq(lobbyCategoryGame.gameId, game.id))
        .innerJoin(gameProvider, eq(game.providerId, gameProvider.id))
        .where(listed)
        .orderBy(asc(lobbyCategoryGame.sortOrder), asc(lobbyCategoryGame.id))
        .limit(limit)
        .offset(pageToOffset(page, limit)),
      db
        .select({ n: count() })
        .from(lobbyCategoryGame)
        .innerJoin(game, eq(lobbyCategoryGame.gameId, game.id))
        .innerJoin(gameProvider, eq(game.providerId, gameProvider.id))
        .where(listed),
    ]);
    return {
      id: category.id,
      name: category.name,
      slug: category.slug,
      games: await this.summarize(db, rows),
      total: n,
      page,
      limit,
    };
  }

  private async loadSearch(q: string) {
    const db = this.drizzle.replica;
    const rows = await db
      .select({ game, provider: gameProvider })
      .from(game)
      .innerJoin(gameProvider, eq(game.providerId, gameProvider.id))
      .where(and(ilike(game.name, likeContains(q)), playableGameCondition()))
      .orderBy(asc(game.name))
      .limit(SEARCH_RESULTS_MAX);
    return this.summarize(db, rows);
  }

  private async summarize(db: DrizzleDb, rows: CatalogRow[]) {
    const gameIds = rows.map((row) => row.game.id);
    const [categories, tags] = await Promise.all([
      categoriesByGameIds(db, gameIds, true),
      tagsByGameIds(db, gameIds),
    ]);
    return rows.map((row) =>
      toGameSummary({
        ...row,
        categories: categories.get(row.game.id) ?? [],
        tags: tags.get(row.game.id) ?? [],
      }),
    );
  }

  private async loadLayout(layoutKey: LobbyLayoutKey): Promise<LobbyResolvedSection[]> {
    const sections = await this.drizzle.db
      .select()
      .from(lobbySection)
      .where(and(eq(lobbySection.layoutKey, layoutKey), eq(lobbySection.isEnabled, true)))
      .orderBy(asc(lobbySection.sortOrder), asc(lobbySection.createdAt));

    const groups = this.groupSections(sections);

    const resolvedGroups = await mapConcurrent(
      [...groups.entries()],
      SECTION_OPERATION_CONCURRENCY,
      ([type, group]) => this.resolveSectionGroup(type, group),
    );
    const byId = new Map(resolvedGroups.flatMap((group) => [...group]));

    return sections.flatMap((section) => {
      const resolved = byId.get(section.id);
      return resolved ? [resolved] : [];
    });
  }

  private async resolveSectionGroup(
    type: string,
    group: LobbySection[],
  ): Promise<Map<string, LobbyResolvedSection>> {
    const definition = this.sectionCatalog.get(type);

    if (!definition) {
      logger.warn(
        { type, sectionIds: group.map((section) => section.id) },
        'Skipping lobby sections with unknown type',
      );
      return new Map<string, LobbyResolvedSection>();
    }

    const validSections: LobbySectionDefinitionInput[] = [];

    for (const section of group) {
      try {
        validSections.push({
          id: section.id,
          config: definition.parseConfig(section.config),
        });
      } catch (err) {
        logger.warn(
          { err, type, sectionId: section.id },
          'Skipping lobby section with invalid config',
        );
      }
    }

    if (validSections.length === 0) {
      return new Map<string, LobbyResolvedSection>();
    }

    let data: Map<string, LobbySectionData>;
    try {
      data = await definition.resolve(validSections);
    } catch (err) {
      logger.warn({ err, type }, 'Skipping lobby sections that failed to resolve');
      return new Map<string, LobbyResolvedSection>();
    }

    const resolved = new Map<string, LobbyResolvedSection>();

    for (const section of group) {
      const sectionData = data.get(section.id);

      if (sectionData === undefined) {
        logger.warn(
          { type, sectionId: section.id },
          'Skipping lobby section that was not resolved',
        );
        continue;
      }

      const parsedData = LobbySectionDataSchema.safeParse(sectionData);

      if (!parsedData.success) {
        logger.warn(
          { issues: parsedData.error.issues, type, sectionId: section.id },
          'Skipping lobby section with invalid resolved data',
        );
        continue;
      }

      resolved.set(section.id, { id: section.id, type, data: parsedData.data });
    }

    return resolved;
  }

  private async validateSections(sections: PreparedLayoutSection[]) {
    const groups = this.groupSections(sections);

    await mapConcurrent(
      [...groups.entries()],
      SECTION_OPERATION_CONCURRENCY,
      async ([type, group]) => {
        const definition = this.requireDefinition(type);
        let validation: LobbySectionValidationResult | undefined;

        try {
          validation = await definition.validate?.(
            group.map((section) => ({ id: section.id, config: section.config })),
          );
        } catch (error) {
          logger.error({ err: error, type }, 'Lobby section validation failed');
          throw error;
        }

        if (validation && !validation.valid) {
          throw new LobbySectionFieldError(
            `Invalid '${type}' section configuration: ${validation.message}`,
          );
        }
      },
    );
  }

  private parseConfig(definition: LobbySectionDefinition, config: LobbySectionConfig) {
    try {
      return definition.parseConfig(config);
    } catch (error) {
      throw new LobbySectionFieldError(
        `Invalid '${definition.type}' section configuration: ${errorMessage(error)}`,
      );
    }
  }

  private groupSections<T extends LobbySectionDefinitionInput & { type: string }>(sections: T[]) {
    const groups = new Map<string, T[]>();

    for (const section of sections) {
      const group = groups.get(section.type);
      if (group) {
        group.push(section);
      } else {
        groups.set(section.type, [section]);
      }
    }

    return groups;
  }

  private requireDefinition(type: string): LobbySectionDefinition {
    const definition = this.sectionCatalog.get(type);

    if (!definition) {
      throw new LobbySectionFieldError(`Unknown lobby section type: ${type}`);
    }

    return definition;
  }

  private async loadAdminSections(tx: DrizzleTx, layoutKey: LobbyLayoutKey) {
    const sections = await tx
      .select()
      .from(lobbySection)
      .where(eq(lobbySection.layoutKey, layoutKey))
      .orderBy(asc(lobbySection.sortOrder), asc(lobbySection.createdAt));

    return sections.map(({ layoutKey: _layoutKey, ...section }) =>
      serializeRow(section, { dateFields: ['createdAt', 'updatedAt'] as const }),
    );
  }

  private assertUniqueSectionIds(sectionIds: string[]) {
    if (new Set(sectionIds).size !== sectionIds.length) {
      throw new LobbySectionFieldError('Section ids must be unique');
    }
  }

  private assertExistingSectionIds(
    existingSections: LobbyAdminSection[],
    preparedSections: PreparedLayoutSection[],
  ) {
    const existingById = new Map(existingSections.map((section) => [section.id, section]));

    for (const section of preparedSections) {
      if (section.isNew) {
        continue;
      }

      const existing = existingById.get(section.id);

      if (!existing) {
        throw new LobbySectionNotFoundError(section.id);
      }

      if (existing.type !== section.type) {
        throw new LobbySectionFieldError(
          `Section type is '${existing.type}', not '${section.type}'`,
        );
      }
    }
  }

  private async replaceSections(
    tx: DrizzleTx,
    layoutKey: LobbyLayoutKey,
    sections: PreparedLayoutSection[],
  ) {
    const sectionIds = sections.map((section) => section.id);
    const inLayout = eq(lobbySection.layoutKey, layoutKey);

    if (sectionIds.length === 0) {
      await tx.delete(lobbySection).where(inLayout);
      return;
    }

    await tx.delete(lobbySection).where(and(inLayout, notInArray(lobbySection.id, sectionIds)));
    await tx
      .insert(lobbySection)
      .values(
        sections.map((section) => ({
          id: section.id,
          layoutKey,
          type: section.type,
          config: section.config,
          sortOrder: section.sortOrder,
          isEnabled: section.isEnabled,
        })),
      )
      .onConflictDoUpdate({
        target: lobbySection.id,
        set: {
          config: sql`excluded.config`,
          sortOrder: sql`excluded.sort_order`,
          isEnabled: sql`excluded.is_enabled`,
          updatedAt: sql`now()`,
        },
      });
  }
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'validation failed';
}
