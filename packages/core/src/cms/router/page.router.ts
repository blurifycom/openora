import { type implementContract, requireAdmin, type AdminGuard } from '@openora/core/server';
import type { cmsContract } from '../contract/index.js';
import { listPages } from '../service/page/list-pages.js';
import { getPage } from '../service/page/get-page.js';
import { createPage } from '../service/page/create-page.js';
import { updatePage } from '../service/page/update-page.js';
import { deletePage } from '../service/page/delete-page.js';
import type { CmsDeps } from '../service/shared/deps.js';

export function pageRouter(
  os: ReturnType<typeof implementContract<typeof cmsContract>>,
  deps: CmsDeps,
  adminGuard: AdminGuard,
) {
  const canCreate = requireAdmin(adminGuard, 'content', 'create');
  const canUpdate = requireAdmin(adminGuard, 'content', 'update');
  const canDelete = requireAdmin(adminGuard, 'content', 'delete');

  return {
    listPages: os.listPages.handler(() => listPages(deps)),

    getPage: os.getPage.handler(({ input }) => getPage(deps, input.slug)),

    createPage: os.createPage
      .use(canCreate)
      .handler(({ input, context: { admin } }) => createPage(deps, input, admin)),

    updatePage: os.updatePage
      .use(canUpdate)
      .handler(({ input, context: { admin } }) => updatePage(deps, input, admin)),

    deletePage: os.deletePage
      .use(canDelete)
      .handler(({ input, context: { admin } }) => deletePage(deps, input.id, admin)),
  };
}
