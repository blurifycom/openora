import type { DrizzleDb } from '@openora/core/server';
import {
  game,
  gameCategory,
  gameCategoryGame,
  gameProvider,
  gameProviderAggregatorMapping,
} from '@openora/core/casino/schema/gaming';
import { DEMO_AGGREGATOR, GAMES } from './fixtures.js';

const slugify = (value: string): string =>
  value
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-+|-+$/g, '');

async function seedDemoProviders(db: DrizzleDb) {
  const providerNames = [...new Set(GAMES.map(([, provider]) => provider))];
  const providerRows = await db
    .insert(gameProvider)
    .values(
      providerNames.map((name) => ({
        slug: slugify(name),
        name,
        isActive: true,
      })),
    )
    .returning();
  const providerByName = new Map(providerRows.map((p) => [p.name, p.id]));
  await db.insert(gameProviderAggregatorMapping).values(
    providerRows.map((provider) => ({
      providerId: provider.id,
      aggregator: DEMO_AGGREGATOR,
      vendorId: provider.slug,
    })),
  );
  return providerByName;
}

async function seedDemoCategories(db: DrizzleDb) {
  const categorySlugs = [...new Set(GAMES.map(([, , category]) => category))];
  const categoryRows = await db
    .insert(gameCategory)
    .values(
      categorySlugs.map((slug, idx) => ({
        slug,
        name: slug.charAt(0).toUpperCase() + slug.slice(1),
        sortOrder: idx,
        isActive: true,
      })),
    )
    .returning();
  const categoryBySlug = new Map(categoryRows.map((c) => [c.slug, c.id]));
  return categoryBySlug;
}

export async function seedDemoGames(db: DrizzleDb) {
  const providerByName = await seedDemoProviders(db);
  const categoryBySlug = await seedDemoCategories(db);
  const gameRows = await db
    .insert(game)
    .values(
      GAMES.map(([name, provider, category]) => {
        const providerId = providerByName.get(provider);
        const categoryId = categoryBySlug.get(category);
        if (!providerId || !categoryId) {
          throw new Error(`seed: missing provider or category for game ${name}`);
        }
        return {
          reviewStatus: 'approved' as const,
          name,
          slug: slugify(name),
          providerId,
          aggregator: DEMO_AGGREGATOR,
          isActive: true,
        };
      }),
    )
    .returning();
  const gameIdBySlug = new Map(gameRows.map((g) => [g.slug, g.id]));
  await db.insert(gameCategoryGame).values(
    GAMES.map(([name, , category]) => {
      const gameId = gameIdBySlug.get(slugify(name));
      const categoryId = categoryBySlug.get(category);
      if (!gameId || !categoryId) {
        throw new Error(`seed: missing game or category link for ${name}`);
      }
      return { gameId, categoryId };
    }),
  );
}
