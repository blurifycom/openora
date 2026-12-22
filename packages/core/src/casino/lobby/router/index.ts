import { ORPCError } from '@orpc/server';
import { DEFAULT_LOBBY_LAYOUT_KEY } from '@openora/core/contracts';
import { implementContract, requireAdmin, type AdminGuard } from '@openora/core/server';
import { lobbyContract } from '../contract/index.js';
import { getLayout } from '../service/layout/get-layout.js';
import { listCategories, getCategoryGames } from '../service/category/list-categories.js';
import { getFeatured } from '../service/featured/get-featured.js';
import { searchGames } from '../service/search/search-games.js';
import { getAdminLayout } from '../service/layout/get-admin-layout.js';
import { replaceLayout } from '../service/layout/replace-layout.js';
import type { LobbyDeps } from '../service/shared/deps.js';

export function createLobbyRouter(
  deps: LobbyDeps,
  adminGuard: AdminGuard,
  { keyedLayouts }: { keyedLayouts: boolean },
) {
  const os = implementContract(lobbyContract);

  return os.router({
    getLayout: os.getLayout.handler(({ input }) => getLayout(deps, input.layoutKey)),
    listCategories: os.listCategories.handler(() => listCategories(deps)),

    getCategoryBySlug: os.getCategoryBySlug.handler(({ input }) =>
      getCategoryGames(deps, input.slug),
    ),

    getFeatured: os.getFeatured.handler(() => getFeatured(deps)),

    search: os.search.handler(({ input }) => searchGames(deps, input.q)),

    getAdminLayout: os.getAdminLayout
      .use(requireAdmin(adminGuard, 'game-config', 'view'))
      .handler(({ input }) => getAdminLayout(deps, input.layoutKey)),

    replaceLayout: os.replaceLayout
      .use(requireAdmin(adminGuard, 'game-config', 'update'))
      .handler(async ({ input, context }) => {
        const { userId, ip, userAgent } = context.admin;
        if (!keyedLayouts && input.layoutKey !== DEFAULT_LOBBY_LAYOUT_KEY) {
          throw new ORPCError('BAD_REQUEST', {
            message: `Saving a lobby layout other than '${DEFAULT_LOBBY_LAYOUT_KEY}' is turned off`,
          });
        }
        return replaceLayout(deps, { ...input, actorId: userId, ip, userAgent });
      }),
  });
}
