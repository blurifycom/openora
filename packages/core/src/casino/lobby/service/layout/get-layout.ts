import { and, eq, asc } from 'drizzle-orm';
import {
  type LobbyLayoutKey,
  DEFAULT_LOBBY_LAYOUT_KEY,
  type LobbySectionDefinitionInput,
  type LobbySectionData,
  LobbySectionDataSchema,
} from '@openora/core/contracts';
import { createLogger, cached, mapConcurrent } from '@openora/core/server';
import type { LobbyResolvedSection } from '../../contract/index.js';
import { lobbySection, type LobbySection } from '../../schema/index.js';
import {
  type LobbyDeps,
  LOBBY_CACHE_TTL_MS,
  SECTION_OPERATION_CONCURRENCY,
} from '../shared/deps.js';
import { groupSections } from '../shared/group-sections.js';

export const lobbyLogger = createLogger('lobby');

export const layoutCacheKey = (layoutKey: LobbyLayoutKey) => `lobby:layout:${layoutKey}`;

export async function getLayout(
  deps: LobbyDeps,
  layoutKey: LobbyLayoutKey = DEFAULT_LOBBY_LAYOUT_KEY,
) {
  return cached(deps.cache, layoutCacheKey(layoutKey), LOBBY_CACHE_TTL_MS, () =>
    loadLayout(deps, layoutKey),
  );
}

async function loadLayout(
  deps: LobbyDeps,
  layoutKey: LobbyLayoutKey,
): Promise<LobbyResolvedSection[]> {
  const sections = await deps.drizzle.db
    .select()
    .from(lobbySection)
    .where(and(eq(lobbySection.layoutKey, layoutKey), eq(lobbySection.isEnabled, true)))
    .orderBy(asc(lobbySection.sortOrder), asc(lobbySection.createdAt));

  const groups = groupSections(sections);

  const resolvedGroups = await mapConcurrent(
    [...groups.entries()],
    SECTION_OPERATION_CONCURRENCY,
    ([type, group]) => resolveSectionGroup(deps, type, group),
  );
  const byId = new Map(resolvedGroups.flatMap((group) => [...group]));

  return sections.flatMap((section) => {
    const resolved = byId.get(section.id);
    return resolved ? [resolved] : [];
  });
}

async function resolveSectionGroup(
  deps: LobbyDeps,
  type: string,
  group: LobbySection[],
): Promise<Map<string, LobbyResolvedSection>> {
  const definition = deps.sectionCatalog.get(type);

  if (!definition) {
    lobbyLogger.warn(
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
      lobbyLogger.warn(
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
    lobbyLogger.warn({ err, type }, 'Skipping lobby sections that failed to resolve');
    return new Map<string, LobbyResolvedSection>();
  }

  const resolved = new Map<string, LobbyResolvedSection>();

  for (const section of group) {
    const sectionData = data.get(section.id);

    if (sectionData === undefined) {
      lobbyLogger.warn(
        { type, sectionId: section.id },
        'Skipping lobby section that was not resolved',
      );
      continue;
    }

    const parsedData = LobbySectionDataSchema.safeParse(sectionData);

    if (!parsedData.success) {
      lobbyLogger.warn(
        { issues: parsedData.error.issues, type, sectionId: section.id },
        'Skipping lobby section with invalid resolved data',
      );
      continue;
    }

    resolved.set(section.id, { id: section.id, type, data: parsedData.data });
  }

  return resolved;
}
