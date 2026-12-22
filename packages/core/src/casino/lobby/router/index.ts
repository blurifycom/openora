import { ORPCError, implement } from '@orpc/server';
import { DEFAULT_LOBBY_LAYOUT_KEY } from '@openora/core/contracts';
import { mapErrors, requireAdmin, type AdminGuard, type OssContext } from '@openora/core/server';
import { lobbyContract } from '../contract/index.js';
import { LobbyCategoryNotFoundError } from '../service/category/category.errors.js';
import {
  LobbyLayoutVersionConflictError,
  LobbySectionFieldError,
  LobbySectionNotFoundError,
} from '../service/layout/layout.errors.js';
import { getLayout } from '../service/layout/get-layout.js';
import { listCategories, getCategoryGames } from '../service/category/list-categories.js';
import { getFeatured } from '../service/featured/get-featured.js';
import { searchGames } from '../service/search/search-games.js';
import { getAdminLayout } from '../service/layout/get-admin-layout.js';
import { replaceLayout } from '../service/layout/replace-layout.js';
import { type LobbyDeps } from '../service/shared/deps.js';

const NOT_FOUND = [LobbySectionNotFoundError];
const BAD_REQUEST = [LobbySectionFieldError];

export function createLobbyRouter({
  lobby,
  adminGuard,
  keyedLayouts,
}: {
  lobby: LobbyDeps;
  adminGuard: AdminGuard;
  keyedLayouts: boolean;
}) {
  const os = implement(lobbyContract).$context<OssContext>();

  return os.router({
    getLayout: os.getLayout.handler(({ input }) => getLayout(lobby, input.layoutKey)),
    listCategories: os.listCategories.handler(() => listCategories(lobby)),

    getCategoryBySlug: os.getCategoryBySlug.handler(({ input }) =>
      mapErrors({ NOT_FOUND: LobbyCategoryNotFoundError }, () =>
        getCategoryGames(lobby, input.slug),
      ),
    ),

    getFeatured: os.getFeatured.handler(() => getFeatured(lobby)),

    search: os.search.handler(({ input }) => searchGames(lobby, input.q)),

    getAdminLayout: os.getAdminLayout
      .use(requireAdmin(adminGuard, 'game-config', 'view'))
      .handler(async ({ input }) => {
        return getAdminLayout(lobby, input.layoutKey);
      }),

    replaceLayout: os.replaceLayout
      .use(requireAdmin(adminGuard, 'game-config', 'update'))
      .handler(async ({ input, context }) => {
        const { userId, ip, userAgent } = context.admin;
        if (!keyedLayouts && input.layoutKey !== DEFAULT_LOBBY_LAYOUT_KEY) {
          throw new ORPCError('BAD_REQUEST', {
            message: `Saving a lobby layout other than '${DEFAULT_LOBBY_LAYOUT_KEY}' is turned off`,
          });
        }
        return mapErrors(
          { NOT_FOUND, BAD_REQUEST, CONFLICT: LobbyLayoutVersionConflictError },
          () => replaceLayout(lobby, { ...input, actorId: userId, ip, userAgent }),
        );
      }),
  });
}
