import { type AdminGuard } from '@openora/core/server';
import { listPromotionReportRows } from '../service/report/list-promotion-report-rows.js';
import { type SportsbookOs, type SportsbookRouterDeps } from './shared.js';

export function reportRouter(
  os: SportsbookOs,
  { bets }: SportsbookRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    promotionReport: os.promotionReport.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'sportsbook', 'view');
      return listPromotionReportRows(bets, input);
    }),
  };
}
