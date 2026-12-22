import { mapErrors, requireAdmin, type AdminGuard } from '@openora/core/server';
import {
  LimitOrderingViolationError,
  LimitRaiseNotAllowedError,
  LimitTwinCurrencyError,
  UnpriceableLimitCurrencyError,
} from '../service/rg-limit/rg-limit.errors.js';
import { setPlayerLimit } from '../service/rg-limit/set-player-limit.js';
import type { ComplianceOs, ComplianceRouterDeps } from './shared.js';

export function rgLimitRouter(
  os: ComplianceOs,
  { rg }: ComplianceRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    setPlayerLimit: os.setPlayerLimit
      .use(requireAdmin(adminGuard, 'compliance', 'manage-rg'))
      .handler(({ input, context }) => {
        const { userId, ip, userAgent } = context.admin;
        return mapErrors(
          {
            BAD_REQUEST: UnpriceableLimitCurrencyError,
            CONFLICT: [
              LimitRaiseNotAllowedError,
              LimitOrderingViolationError,
              LimitTwinCurrencyError,
            ],
          },
          () =>
            setPlayerLimit(rg, {
              userId: input.userId,
              input,
              actorId: userId,
              initiatedBy: 'admin',
              meta: { ip, userAgent },
            }),
        );
      }),
  };
}
