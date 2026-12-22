import {
  EVENT_BUS,
  DRIZZLE,
  ADMIN_GUARD,
  type CoreTokenCatalog,
  type Plugin,
} from '@openora/core/server';
import { CACHE, PLATFORM_CONFIG } from '@openora/core/contracts';
import { createCmsDeps } from './service/shared/deps.js';
import { listCmsBanners } from './service/configuration/list-cms-banners.js';
import { createCmsRouter } from './router/index.js';
import { cmsBannersTool } from './contract/index.js';

export default {
  id: 'cms',
  register(ctx) {
    ctx.routers.add('cms', (c) =>
      createCmsRouter(
        createCmsDeps(
          c.get(DRIZZLE),
          c.get(EVENT_BUS),
          c.get(CACHE),
          c.has(PLATFORM_CONFIG) ? c.get(PLATFORM_CONFIG).cms.allowedBannerImageHosts : [],
          c.has(PLATFORM_CONFIG) ? c.get(PLATFORM_CONFIG).cms.bannerImageCountBounds : {},
        ),
        c.get(ADMIN_GUARD),
      ),
    );
    ctx.mcp.tool(cmsBannersTool, (c) => {
      const banners = { drizzle: c.get(DRIZZLE) };
      return (input) => listCmsBanners(banners, input);
    });
  },
} as const satisfies Plugin<CoreTokenCatalog>;
