import { actorFields, requireAdmin, type AdminGuard } from '@openora/core/server';
import {
  listGameTagsAdmin,
  getGameTag,
  createGameTag,
  updateGameTag,
  deleteGameTag,
} from '../service/tag/create-game-tag.js';
import { type GamingOs, type GamingRouterDeps } from './shared.js';

export function tagRouter(os: GamingOs, { tags }: GamingRouterDeps, adminGuard: AdminGuard) {
  const canView = requireAdmin(adminGuard, 'game-config', 'view');

  return {
    listAdminTags: os.listAdminTags
      .use(canView)
      .handler(({ input }) => listGameTagsAdmin(tags, input)),

    getAdminTag: os.getAdminTag.use(canView).handler(({ input }) => getGameTag(tags, input.id)),

    createTag: os.createTag
      .use(requireAdmin(adminGuard, 'game-config', 'create'))
      .handler(({ input, context }) =>
        createGameTag(tags, { ...input, ...actorFields(context.admin) }),
      ),

    updateTag: os.updateTag
      .use(requireAdmin(adminGuard, 'game-config', 'update'))
      .handler(({ input, context }) =>
        updateGameTag(tags, { ...input, ...actorFields(context.admin) }),
      ),

    deleteTag: os.deleteTag
      .use(requireAdmin(adminGuard, 'game-config', 'delete'))
      .handler(({ input, context }) =>
        deleteGameTag(tags, { ...input, ...actorFields(context.admin) }),
      ),
  };
}
