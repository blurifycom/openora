import { mapErrors, requireAdmin, type AdminGuard } from '@openora/core/server';
import { activateCoolingOff } from '../service/rg-exclusion/activate-cooling-off.js';
import { activateSelfExclusion } from '../service/rg-exclusion/activate-self-exclusion.js';
import { liftCoolingOff } from '../service/rg-exclusion/lift-cooling-off.js';
import { liftSelfExclusion } from '../service/rg-exclusion/lift-self-exclusion.js';
import {
  ActiveExclusionError,
  CoolingOffLiftDisabledError,
  ExclusionNotFoundError,
  ExclusionPeriodNotElapsedError,
  PermanentExclusionLiftError,
} from '../service/rg-exclusion/rg-exclusion.errors.js';
import type { ComplianceOs, ComplianceRouterDeps } from './shared.js';

export function rgExclusionRouter(
  os: ComplianceOs,
  { rg }: ComplianceRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    activateCoolingOff: os.activateCoolingOff
      .use(requireAdmin(adminGuard, 'compliance', 'manage-rg'))
      .handler(({ input, context }) => {
        const { userId, ip, userAgent } = context.admin;
        return mapErrors({ CONFLICT: ActiveExclusionError }, () =>
          activateCoolingOff(rg, {
            userId: input.userId,
            input,
            actorId: userId,
            initiatedBy: 'admin',
            meta: { ip, userAgent },
          }),
        );
      }),

    activateSelfExclusion: os.activateSelfExclusion
      .use(requireAdmin(adminGuard, 'compliance', 'manage-rg'))
      .handler(({ input, context }) => {
        const { userId, ip, userAgent } = context.admin;
        return mapErrors({ CONFLICT: ActiveExclusionError }, () =>
          activateSelfExclusion(rg, {
            userId: input.userId,
            input,
            actorId: userId,
            initiatedBy: 'admin',
            meta: { ip, userAgent },
          }),
        );
      }),

    liftSelfExclusion: os.liftSelfExclusion
      .use(requireAdmin(adminGuard, 'compliance', 'manage-rg'))
      .handler(({ input, context }) => {
        const { userId, ip, userAgent } = context.admin;
        return mapErrors(
          {
            NOT_FOUND: ExclusionNotFoundError,
            CONFLICT: [PermanentExclusionLiftError, ExclusionPeriodNotElapsedError],
          },
          () =>
            liftSelfExclusion(rg, {
              userId: input.userId,
              input,
              actorId: userId,
              meta: { ip, userAgent },
            }),
        );
      }),

    liftCoolingOff: os.liftCoolingOff
      .use(requireAdmin(adminGuard, 'compliance', 'manage-rg'))
      .handler(({ input, context }) => {
        const { userId, ip, userAgent } = context.admin;
        return mapErrors(
          { NOT_FOUND: ExclusionNotFoundError, CONFLICT: CoolingOffLiftDisabledError },
          () =>
            liftCoolingOff(rg, {
              userId: input.userId,
              input,
              actorId: userId,
              meta: { ip, userAgent },
            }),
        );
      }),
  };
}
