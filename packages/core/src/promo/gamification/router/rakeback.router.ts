import { MINUTE_MS, RATE_LIMIT_KEYS, makeRateLimitKey } from '@openora/core/contracts';
import { RakebackClaimRestrictedError } from '../service/rakeback/rakeback.errors.js';
import { getRakebackSummary } from '../service/rakeback/get-rakeback-summary.js';
import { claimRakeback } from '../service/rakeback/claim-rakeback.js';
import { listRakebackAccruals } from '../service/rakeback/list-rakeback-accruals.js';
import { getPlayerRakebackSummary } from '../service/rakeback/get-player-rakeback-summary.js';
import { readRakebackLiability } from '../service/rakeback/read-rakeback-liability.js';
import { voidRakebackAccrual } from '../service/rakeback/void-rakeback-accrual.js';
import {
  assertRateLimit,
  getUserId,
  mapErrors,
  type AdminGuard,
  requireAdmin,
} from '@openora/core/server';
import type { GamificationOs, GamificationRouterDeps } from './shared.js';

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
      const claimed = await mapErrors({ FORBIDDEN: RakebackClaimRestrictedError }, () =>
        claimRakeback(rakebackClaims, userId, input.idempotencyKey),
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
    listAccruals: os.admin.rakeback.listAccruals
      .use(requireAdmin(adminGuard, 'bonus', 'view'))
      .handler(({ input }) => listRakebackAccruals(rakebackAdmin, input)),

    playerSummary: os.admin.rakeback.playerSummary
      .use(requireAdmin(adminGuard, 'bonus', 'view'))
      .handler(({ input }) => getPlayerRakebackSummary(rakebackAdmin, input.userId)),

    liability: os.admin.rakeback.liability
      .use(requireAdmin(adminGuard, 'bonus', 'view'))
      .handler(() => readRakebackLiability(rakebackAdmin)),

    void: os.admin.rakeback.void.handler(async ({ input, context }) => {
      const { userId, ip, userAgent } = await adminGuard.assertSuperAdmin(context);
      return voidRakebackAccrual(rakebackAdmin, {
        adminId: userId,
        accrualId: input.accrualId,
        reason: input.reason,
        meta: { ip, userAgent },
      });
    }),
  };
}
