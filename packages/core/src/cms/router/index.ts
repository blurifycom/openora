import { implementContract, type AdminGuard } from '@openora/core/server';
import { cmsContract } from '../contract/index.js';
import type { CmsDeps } from '../service/shared/deps.js';
import { pageRouter } from './page.router.js';
import { configurationRouter } from './configuration.router.js';
import { imageRouter } from './image.router.js';
import { scheduleRouter } from './schedule.router.js';

export function createCmsRouter(deps: CmsDeps, adminGuard: AdminGuard) {
  const os = implementContract(cmsContract);

  return os.router({
    ...pageRouter(os, deps, adminGuard),
    ...configurationRouter(os, deps, adminGuard),
    ...imageRouter(os, deps, adminGuard),
    ...scheduleRouter(os, deps, adminGuard),
  });
}
