import type { AdminGuard } from '@openora/core/server';
import { implementSportsbook, type SportsbookRouterDeps } from './shared.js';
import { sportsbookSessionRouter } from './session.router.js';
import { betRouter } from './bet.router.js';
import { configRouter } from './config.router.js';
import { restrictionRouter } from './restriction.router.js';
import { findingRouter } from './finding.router.js';
import { debtRouter } from './debt.router.js';
import { reportRouter } from './report.router.js';

export type SportsbookRouterServices = SportsbookRouterDeps & { adminGuard: AdminGuard };

export function createSportsbookRouter({ adminGuard, ...deps }: SportsbookRouterServices) {
  const os = implementSportsbook();

  return os.router({
    ...sportsbookSessionRouter(os, deps),
    ...betRouter(os, deps, adminGuard),
    ...configRouter(os, deps, adminGuard),
    ...restrictionRouter(os, deps, adminGuard),
    ...findingRouter(os, deps, adminGuard),
    ...debtRouter(os, deps, adminGuard),
    ...reportRouter(os, deps, adminGuard),
  });
}
