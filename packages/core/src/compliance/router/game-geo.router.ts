import { mapErrors, requireAdmin, type AdminGuard } from '@openora/core/server';
import {
  GameGeoRuleNotFoundError,
  GeoRuleGameNotFoundError,
} from '../service/game-geo/game-geo.errors.js';
import { deleteGameGeoRules } from '../service/game-geo/delete-game-geo-rules.js';
import { listGameGeoRules } from '../service/game-geo/list-game-geo-rules.js';
import { upsertGameGeoRules } from '../service/game-geo/upsert-game-geo-rules.js';
import type { ComplianceOs, ComplianceRouterDeps } from './shared.js';
import { GameBulkTooManyGamesError } from '@openora/core/contracts';
import { bulkRestrictGameGeoRules } from '../service/game-geo-bulk/bulk-restrict-game-geo-rules.js';
import { bulkUnrestrictGameGeoRules } from '../service/game-geo-bulk/bulk-unrestrict-game-geo-rules.js';

export function gameGeoRouter(
  os: ComplianceOs,
  { geo }: ComplianceRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    upsertGameGeoRules: os.upsertGameGeoRules
      .use(requireAdmin(adminGuard, 'compliance', 'manage-geo'))
      .handler(({ input, context }) => {
        const { userId, ip, userAgent } = context.admin;
        return mapErrors({ NOT_FOUND: GeoRuleGameNotFoundError }, () =>
          upsertGameGeoRules(geo, input, userId, { ip, userAgent }),
        );
      }),

    deleteGameGeoRules: os.deleteGameGeoRules
      .use(requireAdmin(adminGuard, 'compliance', 'manage-geo'))
      .handler(({ input, context }) => {
        const { userId, ip, userAgent } = context.admin;
        return mapErrors({ NOT_FOUND: GameGeoRuleNotFoundError }, () =>
          deleteGameGeoRules(geo, input, userId, { ip, userAgent }),
        );
      }),

    listGameGeoRules: os.listGameGeoRules
      .use(requireAdmin(adminGuard, 'compliance', 'view'))
      .handler(({ input }) => listGameGeoRules(geo, input)),

    bulkRestrictGameGeoRules: os.bulkRestrictGameGeoRules
      .use(requireAdmin(adminGuard, 'compliance', 'manage-geo'))
      .handler(({ input, context }) => {
        const { userId, ip, userAgent } = context.admin;
        return mapErrors({ BAD_REQUEST: GameBulkTooManyGamesError }, () =>
          bulkRestrictGameGeoRules(geo, input, userId, { ip, userAgent }),
        );
      }),

    bulkUnrestrictGameGeoRules: os.bulkUnrestrictGameGeoRules
      .use(requireAdmin(adminGuard, 'compliance', 'manage-geo'))
      .handler(({ input, context }) => {
        const { userId, ip, userAgent } = context.admin;
        return mapErrors({ BAD_REQUEST: GameBulkTooManyGamesError }, () =>
          bulkUnrestrictGameGeoRules(geo, input, userId, { ip, userAgent }),
        );
      }),
  };
}
