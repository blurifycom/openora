import { eq, asc } from 'drizzle-orm';
import { type LobbyLayoutKey, DEFAULT_LOBBY_LAYOUT_KEY } from '@openora/core/contracts';
import { type DrizzleTx, serializeRow } from '@openora/core/server';
import type { LobbyAdminLayout } from '../../contract/index.js';
import { lobbyLayout, lobbySection } from '../../schema/index.js';
import type { LobbyDeps } from '../shared/deps.js';

export async function getAdminLayout(
  deps: LobbyDeps,
  layoutKey: LobbyLayoutKey = DEFAULT_LOBBY_LAYOUT_KEY,
): Promise<LobbyAdminLayout> {
  return deps.drizzle.db.transaction(
    async (tx) => {
      const [layout] = await tx
        .select({ version: lobbyLayout.version })
        .from(lobbyLayout)
        .where(eq(lobbyLayout.layoutKey, layoutKey));

      return {
        version: layout?.version ?? 0,
        sections: await loadAdminSections(tx, layoutKey),
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

export async function loadAdminSections(tx: DrizzleTx, layoutKey: LobbyLayoutKey) {
  const sections = await tx
    .select()
    .from(lobbySection)
    .where(eq(lobbySection.layoutKey, layoutKey))
    .orderBy(asc(lobbySection.sortOrder), asc(lobbySection.createdAt));

  return sections.map(({ layoutKey: _layoutKey, ...section }) =>
    serializeRow(section, { dateFields: ['createdAt', 'updatedAt'] as const }),
  );
}
