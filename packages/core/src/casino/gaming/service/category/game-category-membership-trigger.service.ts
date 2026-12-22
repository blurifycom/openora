import { sql, and, inArray, eq, asc } from 'drizzle-orm';
import {
  createCell,
  type Cell,
  type GameCategoryRuleChange,
  type JobQueueAdapter,
  type DomainEventPayload,
} from '@openora/core/contracts';
import { chunk, createLogger, DrizzleService, type EventBus } from '@openora/core/server';
import {
  GAME_CATEGORY_MEMBERSHIP_SWEEP_QUEUE,
  MEMBERSHIP_SWEEP_CRON,
  MEMBERSHIP_EVENT_DEBOUNCE_MS,
  GAMES_CREATED_EVENT_BATCH,
  MEMBERSHIP_SWEEP_BATCH_LIMIT,
  type GameCategoryMembershipJob,
  GAME_CATEGORY_MEMBERSHIP_QUEUE,
} from '../../contract/index.js';
import { gameCategory, game, gameTagGame, type GameCategory } from '../../schema/index.js';
import type { GameCategoryRuleDeps } from '../shared/game-category-rule-deps.js';
import { isCategoryRuleAffected } from './resolve-rule-game-ids.js';

const logger = createLogger('gaming');

const MEMBERSHIP_JOB_RETRY = {
  attempts: 3,
  backoff: { type: 'exponential', delayMs: 5_000 },
} as const;

const playabilityChange = { providerIds: [], tagIds: [], playabilityChanged: true } as const;

type GameMembershipSnapshot = {
  providerId: string;
  isActive: boolean;
  tagIds: readonly string[];
};

export function membershipChangeForGameUpdate(
  before: GameMembershipSnapshot,
  after: GameMembershipSnapshot,
): GameCategoryRuleChange | null {
  const providerChanged = before.providerId !== after.providerId;
  const beforeTags = new Set(before.tagIds);
  const afterTags = new Set(after.tagIds);
  const movedTagIds = [
    ...before.tagIds.filter((id) => !afterTags.has(id)),
    ...after.tagIds.filter((id) => !beforeTags.has(id)),
  ];
  const playabilityChanged = before.isActive !== after.isActive || providerChanged;
  if (!providerChanged && movedTagIds.length === 0 && !playabilityChanged) {
    return null;
  }
  return {
    providerIds: providerChanged ? [before.providerId, after.providerId] : [],
    tagIds: movedTagIds,
    playabilityChanged,
  };
}

export function mergeChanges(changes: readonly GameCategoryRuleChange[]): GameCategoryRuleChange {
  return {
    providerIds: [...new Set(changes.flatMap((change) => change.providerIds))],
    tagIds: [...new Set(changes.flatMap((change) => change.tagIds))],
    playabilityChanged: changes.some((change) => change.playabilityChanged),
  };
}

type GameCategoryMembershipTriggerServiceOptions = {
  drizzle: DrizzleService;
  events: EventBus;
  jobQueue: JobQueueAdapter;
  rules: GameCategoryRuleDeps;
};

type GameCategoryMembershipTriggerServiceDeps = GameCategoryMembershipTriggerServiceOptions & {
  pendingChange: Cell<GameCategoryRuleChange | null>;
  isFlushScheduled: Cell<boolean>;
};

function gameUpdated(
  deps: GameCategoryMembershipTriggerServiceDeps,
  payload: DomainEventPayload<'gaming.game.updated'>,
) {
  const change = membershipChangeForGameUpdate(payload.before, payload.after);
  if (change) {
    enqueueAffected(deps, change);
  }
}

function gamesCreated(
  deps: GameCategoryMembershipTriggerServiceDeps,
  payload: DomainEventPayload<'gaming.games.created'>,
) {
  void changeForGames(deps, payload.gameIds)
    .then((change) => enqueueAffected(deps, change))
    .catch((err: unknown) => {
      logger.error({ err }, 'gaming.games.created membership-trigger lookup failed');
    });
}

function gamesChanged(
  deps: GameCategoryMembershipTriggerServiceDeps,
  payload: DomainEventPayload<'gaming.games.changed'>,
) {
  const { gameIds, tagIds, providerIds } = payload;
  void changeForGames(deps, gameIds)
    .then((change) =>
      enqueueAffected(
        deps,
        mergeChanges([change, { providerIds, tagIds, playabilityChanged: false }]),
      ),
    )
    .catch((err: unknown) => {
      logger.error({ err }, 'gaming.games.changed membership-trigger lookup failed');
    });
}

function tagDeleted(
  deps: GameCategoryMembershipTriggerServiceDeps,
  payload: DomainEventPayload<'gaming.tag.deleted'>,
) {
  enqueueAffected(deps, {
    providerIds: [],
    tagIds: [payload.tagId],
    playabilityChanged: false,
  });
}

function gamesBulkUpdated(
  deps: GameCategoryMembershipTriggerServiceDeps,
  payload: DomainEventPayload<'gaming.games.bulk_updated'>,
) {
  if (payload.operation === 'add_tags') {
    enqueueAffected(deps, {
      providerIds: [],
      tagIds: payload.tagIds,
      playabilityChanged: false,
    });
    return;
  }
  if (payload.operation === 'set_active') {
    enqueueAffected(deps, playabilityChange);
  }
}

function providerUpdated(
  deps: GameCategoryMembershipTriggerServiceDeps,
  payload: DomainEventPayload<'gaming.provider.updated'>,
) {
  if (payload.before.isActive !== payload.after.isActive) {
    enqueueAffected(deps, playabilityChange);
  }
}

function gameAvailabilityChanged(
  deps: GameCategoryMembershipTriggerServiceDeps,
  payload: DomainEventPayload<'gaming.game.availability_changed'>,
) {
  if (payload.before.isUnavailable !== payload.after.isUnavailable) {
    enqueueAffected(deps, playabilityChange);
  }
}

function scheduleSweep(deps: GameCategoryMembershipTriggerServiceDeps) {
  void deps.jobQueue
    .schedule(
      GAME_CATEGORY_MEMBERSHIP_SWEEP_QUEUE,
      'gaming-category-membership-sweep',
      {},
      { cron: MEMBERSHIP_SWEEP_CRON },
    )
    .catch((err: unknown) => {
      logger.error({ err }, 'gaming.category.membership-sweep schedule failed');
    });
}

function enqueueAffected(
  deps: GameCategoryMembershipTriggerServiceDeps,
  change: GameCategoryRuleChange,
): void {
  deps.pendingChange.update((pending) => (pending ? mergeChanges([pending, change]) : change));
  if (deps.isFlushScheduled.get()) {
    return;
  }
  deps.isFlushScheduled.set(true);
  setTimeout(() => {
    const pending = deps.pendingChange.get();
    deps.pendingChange.set(null);
    deps.isFlushScheduled.set(false);
    void affectedCategoryIds(deps, mergeChanges(pending ? [pending] : []))
      .then(async (categoryIds) => {
        if (categoryIds.length === 0) {
          return;
        }
        await deps.drizzle.db
          .update(gameCategory)
          .set({
            membershipSeq: sql`${gameCategory.membershipSeq} + 1`,
            updatedAt: sql`${gameCategory.updatedAt}`,
          })
          .where(
            and(inArray(gameCategory.id, categoryIds), eq(gameCategory.membershipMode, 'rule')),
          );
        for (const categoryId of categoryIds) {
          enqueue(deps, categoryId, 'event');
        }
      })
      .catch((err: unknown) => {
        logger.error({ err }, 'gaming.category.membership: affected-category lookup failed');
      });
  }, MEMBERSHIP_EVENT_DEBOUNCE_MS).unref();
}

async function affectedCategoryIds(
  deps: GameCategoryMembershipTriggerServiceDeps,
  change: GameCategoryRuleChange,
): Promise<string[]> {
  const rows = await deps.drizzle.db
    .select({ id: gameCategory.id, rule: gameCategory.membershipRule })
    .from(gameCategory)
    .where(eq(gameCategory.membershipMode, 'rule'));
  return rows
    .filter((row) => row.rule && isCategoryRuleAffected(deps.rules, row.rule, change))
    .map((row) => row.id);
}

async function changeForGames(
  deps: GameCategoryMembershipTriggerServiceDeps,
  gameIds: readonly string[],
): Promise<GameCategoryRuleChange> {
  if (gameIds.length === 0) {
    return { providerIds: [], tagIds: [], playabilityChanged: false };
  }
  const [providers, tags] = await Promise.all([
    deps.drizzle.db
      .selectDistinct({ id: game.providerId })
      .from(game)
      .where(inArray(game.id, [...gameIds])),
    deps.drizzle.db
      .selectDistinct({ id: gameTagGame.tagId })
      .from(gameTagGame)
      .where(inArray(gameTagGame.gameId, [...gameIds])),
  ]);
  return {
    providerIds: providers.map((row) => row.id),
    tagIds: tags.map((row) => row.id),
    playabilityChanged: true,
  };
}

async function notifyGamesCreated(
  deps: GameCategoryMembershipTriggerServiceDeps,
  gameIds: readonly string[],
): Promise<void> {
  const uniqueIds = [...new Set(gameIds)];
  for (const batch of chunk(uniqueIds, GAMES_CREATED_EVENT_BATCH)) {
    const rows = await deps.drizzle.db
      .select({ id: game.id })
      .from(game)
      .where(inArray(game.id, batch));
    if (rows.length > 0) {
      await deps.drizzle.db.transaction((tx) =>
        deps.events.emitInTransaction(tx, 'gaming.games.created', {
          gameIds: rows.map((row) => row.id),
        }),
      );
    }
  }
}

async function sweep(deps: GameCategoryMembershipTriggerServiceDeps): Promise<void> {
  const rows = await deps.drizzle.db
    .select({ id: gameCategory.id })
    .from(gameCategory)
    .where(eq(gameCategory.membershipMode, 'rule'))
    .orderBy(sql`${gameCategory.membershipAttemptedAt} ASC NULLS FIRST`, asc(gameCategory.id))
    .limit(MEMBERSHIP_SWEEP_BATCH_LIMIT);
  for (const { id } of rows) {
    enqueue(deps, id, 'schedule');
  }
}

function enqueue(
  deps: GameCategoryMembershipTriggerServiceDeps,
  categoryId: GameCategory['id'],
  trigger: GameCategoryMembershipJob['trigger'],
) {
  deps.jobQueue
    .enqueue(GAME_CATEGORY_MEMBERSHIP_QUEUE, { categoryId, trigger }, MEMBERSHIP_JOB_RETRY)
    .catch((err: unknown) => {
      logger.error({ err, categoryId }, 'gaming.category.membership enqueue failed');
    });
}

export function createGameCategoryMembershipTriggerService({
  drizzle,
  events,
  jobQueue,
  rules,
}: GameCategoryMembershipTriggerServiceOptions) {
  const deps: GameCategoryMembershipTriggerServiceDeps = {
    drizzle,
    events,
    jobQueue,
    rules,
    pendingChange: createCell<GameCategoryRuleChange | null>(null),
    isFlushScheduled: createCell(false),
  };
  return {
    gameUpdated: (payload: DomainEventPayload<'gaming.game.updated'>) => gameUpdated(deps, payload),
    gamesCreated: (payload: DomainEventPayload<'gaming.games.created'>) =>
      gamesCreated(deps, payload),
    gamesChanged: (payload: DomainEventPayload<'gaming.games.changed'>) =>
      gamesChanged(deps, payload),
    tagDeleted: (payload: DomainEventPayload<'gaming.tag.deleted'>) => tagDeleted(deps, payload),
    gamesBulkUpdated: (payload: DomainEventPayload<'gaming.games.bulk_updated'>) =>
      gamesBulkUpdated(deps, payload),
    providerUpdated: (payload: DomainEventPayload<'gaming.provider.updated'>) =>
      providerUpdated(deps, payload),
    gameAvailabilityChanged: (payload: DomainEventPayload<'gaming.game.availability_changed'>) =>
      gameAvailabilityChanged(deps, payload),
    scheduleSweep: () => scheduleSweep(deps),
    enqueueAffected: (change: GameCategoryRuleChange) => enqueueAffected(deps, change),
    affectedCategoryIds: (change: GameCategoryRuleChange) => affectedCategoryIds(deps, change),
    changeForGames: (gameIds: readonly string[]) => changeForGames(deps, gameIds),
    notifyGamesCreated: (gameIds: readonly string[]) => notifyGamesCreated(deps, gameIds),
    sweep: () => sweep(deps),
  };
}

export type GameCategoryMembershipTriggerService = ReturnType<
  typeof createGameCategoryMembershipTriggerService
>;
