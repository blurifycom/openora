import { DRIZZLE } from '@openora/core/server';
import { IDENTITY_READER } from '@openora/core/contracts';
import { promotionReportTool, turnoverExposureTool } from '../contract/index.js';
import { promotionReport } from '../service/report/promotion-report.js';
import { turnoverExposure } from '../service/report/turnover-exposure.js';
import type { SportsbookPluginContext } from './shared.js';

export function wireReportTools(ctx: SportsbookPluginContext) {
  ctx.mcp.tool(turnoverExposureTool, (c) => {
    const turnover = { drizzle: c.get(DRIZZLE), identity: c.get(IDENTITY_READER) };
    return (input) => turnoverExposure(turnover, input);
  });
  ctx.mcp.tool(promotionReportTool, (c) => {
    const drizzle = c.get(DRIZZLE);
    return (input) => promotionReport(drizzle, input);
  });
}
