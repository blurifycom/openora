import { DRIZZLE } from '@openora/core/server';
import { IDENTITY_READER } from '@openora/core/contracts';
import { debtsTool } from '../contract/index.js';
import { summarizeDebts } from '../service/debt/summarize-debts.js';
import type { SportsbookPluginContext } from './shared.js';

export function wireDebtTools(ctx: SportsbookPluginContext) {
  ctx.mcp.tool(debtsTool, (c) => {
    const debts = { drizzle: c.get(DRIZZLE), identity: c.get(IDENTITY_READER) };
    return (input) => summarizeDebts(debts, input);
  });
}
