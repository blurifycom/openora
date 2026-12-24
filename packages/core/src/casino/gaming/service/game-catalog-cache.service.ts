import type { ListGamesInput } from '../contract/index.js';

type PageInput = { page: number; limit: number };

export const catalogCacheKeys = {
  games: (input: ListGamesInput) => `games:${JSON.stringify(input)}`,
  game: (id: string) => `game:${id}`,
  gameBySlug: (slug: string) => `game-slug:${slug}`,
  providers: ({ page, limit, categoryId }: PageInput & { categoryId?: string }) =>
    `providers:${page}:${limit}:${categoryId ?? ''}`,
  provider: (slug: string) => `provider:${slug}`,
  categories: ({ page, limit }: PageInput) => `categories:${page}:${limit}`,
  category: (slug: string) => `category:${slug}`,
};
