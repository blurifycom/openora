import {
  game,
  gameProvider,
  type GameCategory,
  type GameTag,
} from '@openora/core/casino/schema/gaming';
import { toCategorySummary, toGameTagSummary } from '../../../shared/game-catalog.js';

export function toGameSummary(row: {
  game: typeof game.$inferSelect;
  provider: typeof gameProvider.$inferSelect;
  categories: GameCategory[];
  tags: GameTag[];
}) {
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
