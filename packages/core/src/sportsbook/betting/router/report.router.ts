import { requireAdmin, type AdminGuard } from '@openora/core/server';
import { promotionReportOf } from '../service/report/promotion-report-of.js';
import { type SportsbookOs, type SportsbookRouterDeps } from './shared.js';

export function reportRouter(
  os: SportsbookOs,
  { bets }: SportsbookRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    promotionReport: os.promotionReport
      .use(requireAdmin(adminGuard, 'sportsbook', 'view'))
      .handler(({ input }) => promotionReportOf(bets.drizzle.db, input)),
  };
}
