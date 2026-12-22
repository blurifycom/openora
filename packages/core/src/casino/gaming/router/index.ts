import { type AdminGuard } from '@openora/core/server';
import { gamingImplementer, type GamingRouterDeps } from './shared.js';
import { catalogRouter } from './catalog.router.js';
import { roundRouter } from './round.router.js';
import { providerRouter } from './provider.router.js';
import { categoryRouter } from './category.router.js';
import { tagRouter } from './tag.router.js';
import { favoriteRouter } from './favorite.router.js';

export function createGamingRouter({
  adminGuard,
  ...deps
}: GamingRouterDeps & { adminGuard: AdminGuard }) {
  const os = gamingImplementer(deps.cache);

  return os.router({
    ...catalogRouter(os, deps, adminGuard),
    ...roundRouter(os, deps),
    ...providerRouter(os, deps, adminGuard),
    ...categoryRouter(os, deps, adminGuard),
    ...tagRouter(os, deps, adminGuard),
    ...favoriteRouter(os, deps),
  });
}
