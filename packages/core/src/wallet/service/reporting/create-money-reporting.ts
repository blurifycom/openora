import type { MoneyReportingPort } from '@openora/core/contracts';
import type { DrizzleService } from '@openora/core/server';
import { financialSummary } from './financial-summary.js';
import { funnelActivity } from './funnel-activity.js';
import { ggrSeries } from './ggr-series.js';
import { paymentsFlow } from './payments-flow.js';
import { productRevenue } from './product-revenue.js';
import { sportsbookLedgerProbe } from './sportsbook-ledger-probe.js';

export function createMoneyReporting(drizzle: DrizzleService): MoneyReportingPort {
  const hasSportsbookLedger = sportsbookLedgerProbe(drizzle);
  return {
    funnelActivity: (userIds) => funnelActivity(drizzle, userIds),
    summary: (query) => financialSummary(drizzle, hasSportsbookLedger, query),
    products: (query) => productRevenue(drizzle, hasSportsbookLedger, query),
    paymentsFlow: (query) => paymentsFlow(drizzle, query),
    ggr: (query) => ggrSeries(drizzle, query),
  };
}
