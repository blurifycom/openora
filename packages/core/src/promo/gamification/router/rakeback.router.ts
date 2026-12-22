import { MINUTE_MS, RATE_LIMIT_KEYS, makeRateLimitKey } from '@openora/core/contracts';
import { assertRateLimit, getUserId, mapErrors } from '@openora/core/server';
import {
  RakebackAccountBlockedError,
  RakebackBelowMinimumError,
  RakebackClaimConflictError,
  RakebackClaimRestrictedError,
  RakebackNothingToClaimError,
  RakebackAccrualNotFoundError,
  RakebackAccrualNotVoidableError,
} from '../service/rakeback/rakeback.errors.js';
import { getRakebackSummary } from '../service/rakeback/get-rakeback-summary.js';
import { claimRakeback } from '../service/rakeback/claim-rakeback.js';
import { listRakebackAccruals } from '../service/rakeback/list-rakeback-accruals.js';
import { getPlayerRakebackSummary } from '../service/rakeback/get-player-rakeback-summary.js';
import { readRakebackLiability } from '../service/rakeback/read-rakeback-liability.js';
import { voidRakebackAccrual } from '../service/rakeback/void-rakeback-accrual.js';
import { type AdminGuard } from '@openora/core/server';
import { type GamificationOs, type GamificationRouterDeps } from './shared.js';

const RAKEBACK_CLAIM_RATE_LIMIT = { limit: 5, windowMs: MINUTE_MS } as const;

export function rakebackRouter(
  os: GamificationOs,
  { rakebackClaims, rateLimiter }: GamificationRouterDeps,
) {
  return {
    summary: os.rakeback.summary.handler(({ context }) =>
      getRakebackSummary(rakebackClaims, getUserId(context)),
    ),

    claim: os.rakeback.claim.handler(async ({ input, context }) => {
      const userId = getUserId(context);
      await assertRateLimit(
        rateLimiter,
        makeRateLimitKey(RATE_LIMIT_KEYS.RAKEBACK_CLAIM, userId),
        RAKEBACK_CLAIM_RATE_LIMIT,
      );
      const claimed = await mapErrors(
        {
          FORBIDDEN: [RakebackClaimRestrictedError, RakebackAccountBlockedError],
          CONFLICT: [
            RakebackNothingToClaimError,
            RakebackBelowMinimumError,
            RakebackClaimConflictError,
          ],
        },
        () => claimRakeback(rakebackClaims, userId, input.idempotencyKey),
      );
      return {
        claimId: claimed.claimId,
        paid: claimed.paid.map(({ currency, amount }) => ({ currency, amount })),
      };
    }),
  };
}

export function rakebackAdminRouter(
  os: GamificationOs,
  { rakebackAdmin }: GamificationRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    listAccruals: os.admin.rakeback.listAccruals.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'bonus', 'view');
      return listRakebackAccruals(rakebackAdmin, input);
    }),

    playerSummary: os.admin.rakeback.playerSummary.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'bonus', 'view');
      return getPlayerRakebackSummary(rakebackAdmin, input.userId);
    }),

    liability: os.admin.rakeback.liability.handler(async ({ context }) => {
      await adminGuard.assert(context, 'bonus', 'view');
      return readRakebackLiability(rakebackAdmin);
    }),

    void: os.admin.rakeback.void.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assertSuperAdmin(context);
      return mapErrors(
        {
          NOT_FOUND: RakebackAccrualNotFoundError,
          CONFLICT: RakebackAccrualNotVoidableError,
        },
        () =>
          voidRakebackAccrual(rakebackAdmin, {
            adminId: userId,
            accrualId: input.accrualId,
            reason: input.reason,
            meta: { ip, userAgent },
          }),
      );
    }),
  };
}
