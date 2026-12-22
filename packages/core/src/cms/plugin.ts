import {
  EVENT_BUS,
  DRIZZLE,
  ADMIN_GUARD,
  type CoreTokenCatalog,
  type Plugin,
} from '@openora/core/server';
import { CACHE, PLATFORM_CONFIG } from '@openora/core/contracts';
import type { CmsDeps } from './service/shared/deps.js';
import { listCmsBanners } from './service/configuration/list-cms-banners.js';
import { createCmsRouter } from './router/index.js';
import { cmsBannersTool } from './contract/index.js';

export default {
  id: 'cms',
  register(ctx) {
    ctx.routers.add('cms', (c) => {
      const config = c.has(PLATFORM_CONFIG) ? c.get(PLATFORM_CONFIG).cms : undefined;
      const deps: CmsDeps = {
        drizzle: c.get(DRIZZLE),
        events: c.get(EVENT_BUS),
        cache: c.get(CACHE),
        allowedBannerImageHosts: config?.allowedBannerImageHosts ?? [],
        bannerImageCountBounds: config?.bannerImageCountBounds ?? {},
      };
      return createCmsRouter(deps, c.get(ADMIN_GUARD));
    });
    ctx.mcp.tool(cmsBannersTool, (c) => {
      const deps = { drizzle: c.get(DRIZZLE) };
      return (input) => listCmsBanners(deps, input);
    });
  },
} as const satisfies Plugin<CoreTokenCatalog>;
