import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  NOT_FOUND_MESSAGE,
  bindingPlugins,
  containsIgnoreCase,
  formatAgentAction,
  formatAgentTool,
  loadCatalog,
  type CatalogAgentAction,
  type CatalogAgentTool,
} from './catalog.js';

const SCHEMA_MATCH_LIMIT = 30;

export function registerListRoutes(server: McpServer) {
  server.registerTool(
    'list-routes',
    {
      description:
        'List oRPC route namespaces exposed by the platform modules. Pass `module` to scope to a single module and `query` (e.g. "withdraw") to keep only matching routes.',
      inputSchema: {
        module: z.string().optional().describe('Module id to filter by (e.g. "wallet")'),
        query: z.string().optional().describe('Case-insensitive substring of the route'),
      },
    },
    async ({ module: mod, query }) => {
      const loaded = loadCatalog();
      if (!loaded) {
        return { content: [{ type: 'text' as const, text: NOT_FOUND_MESSAGE }] };
      }
      const c = loaded.catalog;
      const modules = mod ? c.modules.filter((m) => m.id === mod) : c.modules;
      if (mod && modules.length === 0) {
        return {
          content: [
            {
              type: 'text' as const,
              text: `Module "${mod}" not found. Run catalog-overview to see module ids.`,
            },
          ],
        };
      }
      const lines: string[] = [];
      for (const m of modules) {
        const routes = m.routes.filter((r) => !query || containsIgnoreCase(query, r));
        if (routes.length > 0) {
          lines.push(`${m.id}:\n${routes.map((r) => `  ${r}`).join('\n')}`);
        }
      }
      const text =
        lines.join('\n\n') ||
        (query ? `No route matches "${query}".` : 'No routes defined in the catalog yet.');
      return { content: [{ type: 'text' as const, text }] };
    },
  );
}

function registerListAgentTools(server: McpServer) {
  server.registerTool(
    'list-agent-tools',
    {
      description:
        'List the agent surface: MCP tools (read calls a model may make during a run) and action types (state changes a model may only propose; an idempotent executor runs them after approval). Each entry shows its IAM resource:action, schema version and owning module. Modules register them in plugin.ts with ctx.mcp.tool(defineMcpTool({...}), factory) and ctx.actions.register(defineActionType({...}), factory); consumers reach them only through the MCP_KERNEL token, which validates input, checks IAM, applies the output allow-list and audits every call. Pass `module` to scope to one module and `query` to match ids, titles and descriptions.',
      inputSchema: {
        module: z.string().optional().describe('Module id to filter by (e.g. "wallet")'),
        query: z
          .string()
          .optional()
          .describe('Case-insensitive substring of the id, title or description'),
      },
    },
    async ({ module: mod, query }) => {
      const loaded = loadCatalog();
      if (!loaded) {
        return { content: [{ type: 'text' as const, text: NOT_FOUND_MESSAGE }] };
      }
      const c = loaded.catalog;
      const matches = (e: CatalogAgentTool | CatalogAgentAction) =>
        (!mod || e.module === mod) &&
        (!query || containsIgnoreCase(query, e.id, e.title ?? '', e.description ?? ''));
      const tools = (c.agentTools ?? []).filter(matches);
      const actions = (c.agentActions ?? []).filter(matches);
      const lines: string[] = [`=== Agent tools (${tools.length}) ===`];
      lines.push(...(tools.length > 0 ? tools.flatMap(formatAgentTool) : ['(none)']));
      lines.push(`\n=== Agent action types (${actions.length}) ===`);
      lines.push(...(actions.length > 0 ? actions.flatMap(formatAgentAction) : ['(none)']));
      return { content: [{ type: 'text' as const, text: lines.join('\n') }] };
    },
  );
}

function registerDescribeModule(server: McpServer) {
  server.registerTool(
    'describe-module',
    {
      description:
        "Describe one platform module from the catalog: its group (player/backoffice/platform), Drizzle tables, and oRPC routes. Use this to understand a module's surface before extending or integrating with it.",
      inputSchema: { name: z.string().describe('Module id (e.g. "wallet", "gaming")') },
    },
    async ({ name }) => {
      const loaded = loadCatalog();
      if (!loaded) {
        return { content: [{ type: 'text' as const, text: NOT_FOUND_MESSAGE }] };
      }
      const c = loaded.catalog;
      const m = c.modules.find((x) => x.id === name);
      if (!m) {
        const ids = c.modules.map((x) => x.id).join(', ');
        return {
          content: [
            {
              type: 'text' as const,
              text: `Module "${name}" not found.\n\nAvailable modules: ${ids}`,
            },
          ],
        };
      }
      const lines: string[] = [`=== Module: ${m.id} (${m.group}) ===`];
      lines.push(
        `\n--- Tables ---\n${m.tables.length > 0 ? m.tables.map((t) => `- ${t}`).join('\n') : '(none)'}`,
      );
      lines.push(
        `\n--- Routes ---\n${m.routes.length > 0 ? m.routes.map((r) => `- ${r}`).join('\n') : '(none)'}`,
      );
      const eventSegments = [m.id, m.id.replaceAll('-', '_')];
      const events = c.events.filter((e) => e.split('.').some((s) => eventSegments.includes(s)));
      lines.push(
        `\n--- Events named after this module ---\n${events.length > 0 ? events.map((e) => `- ${e}`).join('\n') : '(none - try list-events query=<word>)'}`,
      );
      const seams = c.adapters.filter((a) =>
        bindingPlugins(a).some((p) => p === m.id || p.endsWith(`/${m.id}`)),
      );
      if (seams.length > 0) {
        const seamLines = seams.map((a) => `- ${a.category} -> ${a.token}`).join('\n');
        lines.push(
          `\n--- Adapter seams this module binds or reads (methods: list-adapters query=<category>) ---\n${seamLines}`,
        );
      }
      const tools = (c.agentTools ?? []).filter((t) => t.module === m.id);
      const actions = (c.agentActions ?? []).filter((a) => a.module === m.id);
      if (tools.length > 0) {
        lines.push(`\n--- Agent tools ---\n${tools.flatMap(formatAgentTool).join('\n')}`);
      }
      if (actions.length > 0) {
        lines.push(
          `\n--- Agent action types ---\n${actions.flatMap(formatAgentAction).join('\n')}`,
        );
      }
      return { content: [{ type: 'text' as const, text: lines.join('\n') }] };
    },
  );
}

function registerSchemaGet(server: McpServer) {
  server.registerTool(
    'schema-get',
    {
      description:
        'Locate a Zod contract schema by name and return the file that defines it. The actual shape is read from the package types you have installed; this tells you WHERE the schema lives so you can import it.',
      inputSchema: {
        name: z
          .string()
          .min(1)
          .describe('Schema name, e.g. "WalletBalance" or "WalletBalanceSchema"'),
      },
    },
    async ({ name }) => {
      const loaded = loadCatalog();
      if (!loaded) {
        return { content: [{ type: 'text' as const, text: NOT_FOUND_MESSAGE }] };
      }
      const c = loaded.catalog;
      const candidates = name.endsWith('Schema') ? [name] : [`${name}Schema`, name];
      const hit = c.schemas.find((s) => candidates.includes(s.name));
      if (hit) {
        return { content: [{ type: 'text' as const, text: `${hit.name}\n${hit.file}` }] };
      }
      const close = c.schemas.filter((s) => containsIgnoreCase(name, s.name));
      const shown = close
        .slice(0, SCHEMA_MATCH_LIMIT)
        .map((s) => `- ${s.name}  ${s.file}`)
        .join('\n');
      const more =
        close.length > SCHEMA_MATCH_LIMIT
          ? `\n(${close.length - SCHEMA_MATCH_LIMIT} more - narrow the name)`
          : '';
      const text =
        close.length > 0
          ? `No schema named "${name}". Names containing it:\n${shown}${more}`
          : `No schema name contains "${name}". Try a shorter word (e.g. "Withdraw").`;
      return { content: [{ type: 'text' as const, text }] };
    },
  );
}

export function registerCatalogTools(server: McpServer) {
  registerListAgentTools(server);
  registerDescribeModule(server);
  registerSchemaGet(server);
}
