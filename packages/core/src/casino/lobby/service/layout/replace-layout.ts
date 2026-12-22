import { eq, and, notInArray, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import {
  type User,
  type ClientMeta,
  type LobbySectionType,
  type LobbySectionConfig,
  type LobbyLayoutKey,
  DEFAULT_LOBBY_LAYOUT_KEY,
  type LobbySectionValidationResult,
  type LobbySectionDefinition,
} from '@openora/core/contracts';
import {
  withAdvisoryXactLock,
  invalidate,
  mapConcurrent,
  type DrizzleTx,
} from '@openora/core/server';
import type {
  ReplaceLobbyLayoutInput,
  LobbyAdminLayout,
  LobbyAdminSection,
} from '../../contract/index.js';
import { lobbyLayout, lobbySection } from '../../schema/index.js';
import { type LobbyDeps, SECTION_OPERATION_CONCURRENCY } from '../shared/deps.js';
import { groupSections } from '../shared/group-sections.js';
import { loadAdminSections } from './get-admin-layout.js';
import { layoutCacheKey, lobbyLogger } from './get-layout.js';
import {
  LobbyLayoutVersionConflictError,
  LobbySectionFieldError,
  LobbySectionNotFoundError,
} from './layout.errors.js';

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

const layoutLockKey = (layoutKey: LobbyLayoutKey) => `lobby:layout-lock:${layoutKey}`;

export async function replaceLayout(
  deps: LobbyDeps,
  input: ReplaceLayoutInput,
): Promise<LobbyAdminLayout> {
  const { actorId, ip, userAgent, layoutKey = DEFAULT_LOBBY_LAYOUT_KEY } = input;

  assertUniqueSectionIds(input.sections.flatMap((section) => section.id ?? []));

  const preparedSections = input.sections.map((section, sortOrder) => {
    const definition = requireDefinition(deps, section.type);

    return {
      id: section.id ?? randomUUID(),
      isNew: section.id === undefined,
      type: section.type,
      config: parseConfig(definition, section.config),
      isEnabled: section.isEnabled,
      sortOrder,
    };
  });
  await validateSections(deps, preparedSections);

  const after = await deps.drizzle.db.transaction((tx) =>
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
        sections: await loadAdminSections(tx, layoutKey),
      };
      assertExistingSectionIds(before.sections, preparedSections);
      await replaceSections(tx, layoutKey, preparedSections);

      const nextVersion = layout.version + 1;
      await tx
        .update(lobbyLayout)
        .set({ version: nextVersion })
        .where(eq(lobbyLayout.id, layout.id));
      const after = {
        version: nextVersion,
        sections: await loadAdminSections(tx, layoutKey),
      };
      await deps.events.emitInTransaction(tx, 'lobby.layout.updated', {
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

  await invalidate(deps.cache, layoutCacheKey(layoutKey));

  return after;
}

async function runValidation(
  definition: LobbySectionDefinition,
  type: string,
  group: PreparedLayoutSection[],
): Promise<LobbySectionValidationResult | undefined> {
  try {
    return await definition.validate?.(
      group.map((section) => ({ id: section.id, config: section.config })),
    );
  } catch (error) {
    lobbyLogger.error({ err: error, type }, 'Lobby section validation failed');
    throw error;
  }
}

async function validateSections(deps: LobbyDeps, sections: PreparedLayoutSection[]) {
  const groups = groupSections(sections);

  await mapConcurrent(
    [...groups.entries()],
    SECTION_OPERATION_CONCURRENCY,
    async ([type, group]) => {
      const definition = requireDefinition(deps, type);
      const validation = await runValidation(definition, type, group);

      if (validation && !validation.valid) {
        throw new LobbySectionFieldError(
          `Invalid '${type}' section configuration: ${validation.message}`,
        );
      }
    },
  );
}

function parseConfig(definition: LobbySectionDefinition, config: LobbySectionConfig) {
  try {
    return definition.parseConfig(config);
  } catch (error) {
    throw new LobbySectionFieldError(
      `Invalid '${definition.type}' section configuration: ${errorMessage(error)}`,
    );
  }
}

function requireDefinition(deps: LobbyDeps, type: string): LobbySectionDefinition {
  const definition = deps.sectionCatalog.get(type);

  if (!definition) {
    throw new LobbySectionFieldError(`Unknown lobby section type: ${type}`);
  }

  return definition;
}

function assertUniqueSectionIds(sectionIds: string[]) {
  if (new Set(sectionIds).size !== sectionIds.length) {
    throw new LobbySectionFieldError('Section ids must be unique');
  }
}

function assertExistingSectionIds(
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
      throw new LobbySectionFieldError(`Section type is '${existing.type}', not '${section.type}'`);
    }
  }
}

async function replaceSections(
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

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'validation failed';
}
