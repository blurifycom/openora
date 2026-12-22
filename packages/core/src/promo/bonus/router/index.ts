import { implementContract, type AdminGuard } from '@openora/core/server';
import { bonusContract } from '../contract/index.js';
import type { BonusRouterDeps } from './shared.js';
import { offerPlayerRouter, offerAdminRouter } from './offer.router.js';
import { grantPlayerRouter, grantAdminRouter } from './grant.router.js';
import { fundsAdminRouter, balanceRouter } from './funds.router.js';
import { conversionAdminRouter } from './conversion.router.js';
import { weightAdminRouter } from './weight.router.js';

export function createBonusRouter({
  adminGuard,
  ...deps
}: BonusRouterDeps & { adminGuard: AdminGuard }) {
  const os = implementContract(bonusContract);
  return os.router({
    offers: offerPlayerRouter(os, deps),
    admin: {
      players: fundsAdminRouter(os, deps, adminGuard),
      grants: {
        ...grantAdminRouter(os, deps, adminGuard),
        ...conversionAdminRouter(os, deps, adminGuard),
      },
      offers: offerAdminRouter(os, deps, adminGuard),
      weights: weightAdminRouter(os, deps, adminGuard),
    },
    balance: balanceRouter(os, deps),
    grants: grantPlayerRouter(os, deps),
  });
}
