import { requireAdmin, type AdminGuard } from '@openora/core/server';
import { changeConfig } from '../service/config/change-config.js';
import { readConfig } from '../service/config/read-config.js';
import { setSportsbookSuspended } from '../service/config/set-sportsbook-suspended.js';
import { type SportsbookOs, type SportsbookRouterDeps } from './shared.js';

export function configRouter(
  os: SportsbookOs,
  { config }: SportsbookRouterDeps,
  adminGuard: AdminGuard,
) {
  const canView = requireAdmin(adminGuard, 'sportsbook', 'view');
  const canConfigure = requireAdmin(adminGuard, 'sportsbook', 'configure');
  const canSuspend = requireAdmin(adminGuard, 'sportsbook', 'suspend');

  return {
    getConfig: os.getConfig.use(canView).handler(() => readConfig(config)),

    updateConfig: os.updateConfig
      .use(canConfigure)
      .handler(({ input, context }) => changeConfig(config, input, context.admin)),

    suspend: os.suspend
      .use(canSuspend)
      .handler(({ input, context }) =>
        setSportsbookSuspended(config, true, input.reason, context.admin),
      ),

    resume: os.resume
      .use(canSuspend)
      .handler(({ input, context }) =>
        setSportsbookSuspended(config, false, input.reason, context.admin),
      ),
  };
}
