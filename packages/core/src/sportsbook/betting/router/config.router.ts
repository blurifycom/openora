import { type AdminGuard } from '@openora/core/server';
import { mapErrors } from '@openora/core/server';
import { SportsbookConfigInvalidError } from '../service/config/config.errors.js';
import { readConfig } from '../service/config/read-config.js';
import { changeConfig } from '../service/config/change-config.js';
import { setSportsbookSuspended } from '../service/config/set-sportsbook-suspended.js';
import { type SportsbookOs, type SportsbookRouterDeps } from './shared.js';

export function configRouter(
  os: SportsbookOs,
  { config }: SportsbookRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    getConfig: os.getConfig.handler(async ({ context }) => {
      await adminGuard.assert(context, 'sportsbook', 'view');
      return readConfig(config);
    }),

    updateConfig: os.updateConfig.handler(async ({ input, context }) => {
      const actor = await adminGuard.assert(context, 'sportsbook', 'configure');
      return mapErrors({ BAD_REQUEST: SportsbookConfigInvalidError }, () =>
        changeConfig(config, input, actor),
      );
    }),

    suspend: os.suspend.handler(async ({ input, context }) => {
      const actor = await adminGuard.assert(context, 'sportsbook', 'suspend');
      return setSportsbookSuspended(config, true, input.reason, actor);
    }),

    resume: os.resume.handler(async ({ input, context }) => {
      const actor = await adminGuard.assert(context, 'sportsbook', 'suspend');
      return setSportsbookSuspended(config, false, input.reason, actor);
    }),
  };
}
