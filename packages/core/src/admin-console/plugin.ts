import {
  ADMIN_GAME_REPORTING,
  ADMIN_PLAYER_ACTIVITY,
  ADMIN_ROLE_ASSIGNMENT_DIRECTORY,
  ADMIN_USER_DIRECTORY,
  ADMIN_WALLET_REPORTING,
  AUDIT_WRITER,
} from '@openora/core/contracts';
import { ADMIN_GUARD, type CoreTokenCatalog, type Plugin } from '@openora/core/server';

import { createBackofficeRouter } from './router/index.js';

export default {
  id: 'admin-console',
  dependsOn: ['identity', 'audit', 'iam'],
  requiresPorts: [ADMIN_WALLET_REPORTING, ADMIN_GAME_REPORTING],
  register(ctx) {
    ctx.routers.add('backoffice', (c) =>
      createBackofficeRouter(
        {
          users: c.get(ADMIN_USER_DIRECTORY),
          reporting: c.get(ADMIN_WALLET_REPORTING),
          gameReporting: c.get(ADMIN_GAME_REPORTING),
          playerActivity: c.get(ADMIN_PLAYER_ACTIVITY),
          roleAssignments: c.get(ADMIN_ROLE_ASSIGNMENT_DIRECTORY),
        },
        c.get(ADMIN_GUARD),
        c.get(AUDIT_WRITER),
      ),
    );
  },
} as const satisfies Plugin<CoreTokenCatalog>;
