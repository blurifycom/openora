import { z } from 'zod';
import {
  LOBBY_SECTION_CATALOG,
  createLobbySectionCatalog,
  defineLobbySection,
} from '@openora/core/contracts';
import type { CoreTokenCatalog, Plugin } from '@openora/core/server';

export const TEST_LOBBY_SECTION_TYPE = 'test-heading';
export const REFUSED_LOBBY_HEADING = 'refused heading';

const headingSection = defineLobbySection({
  type: TEST_LOBBY_SECTION_TYPE,
  configSchema: z.object({ heading: z.string().min(1) }).strict(),
  validate: async (sections) =>
    sections.some(({ config }) => config.heading === REFUSED_LOBBY_HEADING)
      ? { valid: false, message: 'heading is refused' }
      : { valid: true },
  resolve: async (sections) =>
    new Map(sections.map(({ id, config }) => [id, { heading: config.heading }])),
});

export default {
  id: 'testing-lobby-section',
  dependsOn: ['lobby'],
  register(ctx) {
    ctx.provide(LOBBY_SECTION_CATALOG, () => createLobbySectionCatalog([headingSection]));
  },
} satisfies Plugin<CoreTokenCatalog>;
