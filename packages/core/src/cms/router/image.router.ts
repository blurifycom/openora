import { type implementContract, requireAdmin, type AdminGuard } from '@openora/core/server';
import type { cmsContract } from '../contract/index.js';
import { setBannerImage } from '../service/image/set-banner-image.js';
import { reorderBannerSlots } from '../service/image/reorder-banner-slots.js';
import { deleteBannerImage } from '../service/image/delete-banner-image.js';
import type { CmsDeps } from '../service/shared/deps.js';

export function imageRouter(
  os: ReturnType<typeof implementContract<typeof cmsContract>>,
  deps: CmsDeps,
  adminGuard: AdminGuard,
) {
  const canUpdate = requireAdmin(adminGuard, 'content', 'update');

  return {
    setBannerImage: os.setBannerImage
      .use(canUpdate)
      .handler(({ input, context: { admin } }) => setBannerImage(deps, input, admin)),

    reorderBannerSlots: os.reorderBannerSlots
      .use(canUpdate)
      .handler(({ input, context: { admin } }) => reorderBannerSlots(deps, input, admin)),

    deleteBannerImage: os.deleteBannerImage
      .use(canUpdate)
      .handler(({ input, context: { admin } }) => deleteBannerImage(deps, input.id, admin)),
  };
}
