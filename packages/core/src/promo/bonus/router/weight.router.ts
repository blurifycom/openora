import { type AdminGuard, requireAdmin } from '@openora/core/server';
import { listWeightProfiles } from '../service/weight/list-weight-profiles.js';
import { createWeightProfile } from '../service/weight/create-weight-profile.js';
import { setWeightProfile } from '../service/weight/set-weight-profile.js';
import type { BonusRouterOs, BonusRouterDeps } from './shared.js';

export function weightAdminRouter(
  os: BonusRouterOs,
  { weights }: BonusRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    list: os.admin.weights.list
      .use(requireAdmin(adminGuard, 'bonus', 'view'))
      .handler(() => listWeightProfiles(weights)),

    create: os.admin.weights.create
      .use(requireAdmin(adminGuard, 'bonus', 'create'))
      .handler(({ input, context: { admin } }) =>
        createWeightProfile(weights, admin.userId, input),
      ),

    set: os.admin.weights.set
      .use(requireAdmin(adminGuard, 'bonus', 'update'))
      .handler(({ input, context: { admin } }) => setWeightProfile(weights, admin.userId, input)),
  };
}
