import { CACHE, MONEY_REPORTING } from '@openora/core/contracts';
import { ADMIN_GUARD, DRIZZLE, once } from '@openora/core/server';
import type { CoreTokenCatalog, Plugin, TypedContainer } from '@openora/core/server';
import { financialSummaryTool, ggrSummaryTool, paymentsFlowDailyTool } from './contract/index.js';
import { createFinancialAnalyticsService } from './service/financial-analytics.service.js';
import { createFunnelAnalyticsService } from './service/funnel-analytics.service.js';
import { createAnalyticsRouter } from './router/index.js';

export default {
  id: 'analytics',
  dependsOn: ['identity', 'profile'],
  requiresPorts: [MONEY_REPORTING],
  register(ctx) {
    const financialAnalytics = once((c: TypedContainer<CoreTokenCatalog>) =>
      createFinancialAnalyticsService({ reporting: c.get(MONEY_REPORTING), cache: c.get(CACHE) }),
    );

    ctx.mcp.tool(ggrSummaryTool, (c) => {
      const financial = financialAnalytics(c);
      return (input) => financial.ggrSummary(input);
    });
    ctx.mcp.tool(financialSummaryTool, (c) => {
      const financial = financialAnalytics(c);
      return (input) => financial.financialSummary(input);
    });
    ctx.mcp.tool(paymentsFlowDailyTool, (c) => {
      const financial = financialAnalytics(c);
      return (input) => financial.paymentsFlow(input);
    });

    ctx.routers.add('analytics', (c) =>
      createAnalyticsRouter(
        financialAnalytics(c),
        createFunnelAnalyticsService({
          drizzle: c.get(DRIZZLE),
          cache: c.get(CACHE),
          reporting: c.get(MONEY_REPORTING),
        }),
        c.get(ADMIN_GUARD),
      ),
    );
  },
} as const satisfies Plugin<CoreTokenCatalog>;
