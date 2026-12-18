import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  NOT_FOUND_MESSAGE,
  bindingPlugins,
  containsIgnoreCase,
  formatAdapter,
  loadCatalog,
  packageDir,
  withCatalog,
} from './catalog.js';
import { buildDepGraph, impactOf, type DepGraph } from './dep-graph.js';

export type SharedToolOptions = { root?: string };

export function registerCatalogOverview(server: McpServer, { root }: SharedToolOptions = {}) {
  server.registerTool(
    'catalog-overview',
    {
      description:
        'START HERE. A concise "what can I extend" summary of the OSS igaming platform you are consuming: counts of modules/events/schemas, the adapter swap-seam table (category/interface/token/status), and the igaming-config fields. Read this first to orient before drilling into the other tools.',
      inputSchema: {},
    },
    withCatalog((c) => {
      const lines: string[] = ['=== OSS igaming platform catalog ==='];
      lines.push(
        `modules: ${c.modules.length}  adapters: ${c.adapters.length}  events: ${c.events.length}  ` +
          `schemas: ${c.schemas.length}  agent tools: ${c.agentTools?.length ?? 0}  ` +
          `action types: ${c.agentActions?.length ?? 0}`,
      );

      const stubs = c.adapters.filter((a) => a.status !== 'wired').map((a) => a.category);
      lines.push('\n--- Adapter seams (details: list-adapters <query>) ---');
      lines.push(c.adapters.map((a) => a.category).join(', '));
      lines.push(`stubs awaiting an implementation: ${stubs.join(', ') || '(none)'}`);
      lines.push(`\n--- Modules (details: describe-module <id>) ---`);
      lines.push(c.modules.map((m) => m.id).join(', '));

      lines.push(`\n--- Config (${c.config.token}) ---`);
      for (const f of c.config.fields) {
        lines.push(`- ${f.key}${f.note ? `: ${f.note}` : ''}`);
      }

      lines.push(
        '\nNext: list-adapters | list-routes | list-events | list-agent-tools | describe-module <name> | schema-get <name> | get-config-schema',
      );
      return lines.join('\n');
    }, root),
  );
}

export function registerListAdapters(server: McpServer, { root }: SharedToolOptions = {}) {
  server.registerTool(
    'list-adapters',
    {
      description:
        'List the vendor adapter swap-seams (PSP/KYC/game/aggregator/geo-ip/notification). For each: the interface to implement, the DI token to bind it to, whether it is already wired or a stub awaiting an implementation, and which module plugins bind it. Use this to find the integration point for a third-party vendor. Pass `query` (e.g. "withdrawal", "kyc") to keep the output short.',
      inputSchema: {
        query: z
          .string()
          .optional()
          .describe('Case-insensitive filter on category, interface, token or binding module'),
      },
    },
    async ({ query }) => {
      const loaded = loadCatalog(root);
      if (!loaded) {
        return { content: [{ type: 'text' as const, text: NOT_FOUND_MESSAGE }] };
      }
      const adapters = loaded.catalog.adapters.filter(
        (a) =>
          !query ||
          containsIgnoreCase(
            query,
            a.category,
            a.interface,
            a.token,
            ...(a.methods ?? []),
            ...bindingPlugins(a),
          ),
      );
      const text =
        adapters.length > 0
          ? `=== Adapter seams (${adapters.length}) ===\n${adapters.map(formatAdapter).join('\n')}`
          : `No adapter seam matches "${query}".`;
      return { content: [{ type: 'text' as const, text }] };
    },
  );
}

export function registerListEvents(server: McpServer, { root }: SharedToolOptions = {}) {
  server.registerTool(
    'list-events',
    {
      description:
        'List the cross-module domain events you can subscribe to (via ctx.events.on in a plugin) or that signal platform activity. Use this to find the event to hook into for side effects. Pass `query` (e.g. "withdrawal", "promo.bonus") to keep the output short.',
      inputSchema: {
        query: z.string().optional().describe('Case-insensitive substring of the event name'),
      },
    },
    async ({ query }) => {
      const loaded = loadCatalog(root);
      if (!loaded) {
        return { content: [{ type: 'text' as const, text: NOT_FOUND_MESSAGE }] };
      }
      const events = loaded.catalog.events.filter((e) => !query || containsIgnoreCase(query, e));
      const text =
        events.length > 0
          ? `=== Domain events (${events.length}) ===\n${events.map((e) => `- ${e}`).join('\n')}`
          : `No event matches "${query}".`;
      return { content: [{ type: 'text' as const, text }] };
    },
  );
}

function platformGraph(): DepGraph | null {
  const shipped = join(packageDir, 'docs', 'dep-graph.json');
  return existsSync(shipped) ? (JSON.parse(readFileSync(shipped, 'utf8')) as DepGraph) : null;
}

const listOf = (items: string[], max = 40) =>
  items.length === 0
    ? '  (none)'
    : items
        .slice(0, max)
        .map((i) => ` - ${i}`)
        .join('\n') + (items.length > max ? `\n  (+${items.length - max} more)` : '');

export function registerImpact(server: McpServer, { root }: SharedToolOptions = {}) {
  let builtGraph: DepGraph | null = null;

  const localGraph = (rebuild: boolean): DepGraph => {
    const cwd = root ?? process.cwd();
    const prebuilt = join(cwd, 'dep-graph.json');
    if (!rebuild && existsSync(prebuilt)) {
      return JSON.parse(readFileSync(prebuilt, 'utf8')) as DepGraph;
    }
    if (rebuild || !builtGraph) {
      builtGraph = buildDepGraph(cwd);
    }
    return builtGraph;
  };

  server.registerTool(
    'impact',
    {
      description:
        'Blast radius of a change: for each repo-relative file, the files that import it (transitively), and for a platform file (packages/core/src/...) the public @openora/* entry points it reaches plus the consumer files importing them. Use before editing a shared file, or to decide what to re-test after a change.',
      inputSchema: {
        files: z
          .array(z.string())
          .min(1)
          .describe('Repo-relative paths, e.g. "apps/web/src/lib/x.ts"'),
        depth: z
          .number()
          .int()
          .min(1)
          .max(10)
          .optional()
          .describe('Import hops to follow (default 4)'),
        rebuild: z
          .boolean()
          .optional()
          .describe('Re-cruise the repo instead of using a cached graph'),
      },
    },
    async ({ files, depth = 4, rebuild = false }) => {
      let local: DepGraph;
      try {
        local = localGraph(rebuild);
      } catch (error) {
        return {
          content: [{ type: 'text' as const, text: `Could not build the graph: ${String(error)}` }],
        };
      }
      const platform = platformGraph();
      const sections = files.map((file) => {
        const known = (g: DepGraph) =>
          file in g.dependents || file in g.entryPoints || file in g.platform;
        const onPlatform = platform && !known(local) && known(platform);
        const impact = onPlatform
          ? impactOf(platform, file, depth, local)
          : impactOf(local, file, depth);
        const lines = [
          `=== ${file} ===`,
          `Importers (${impact.importers.length}):`,
          listOf(impact.importers),
        ];
        if (impact.specifiers.length > 0) {
          lines.push(`Public entry points reached:`, listOf(impact.specifiers));
        }
        if (onPlatform) {
          lines.push(`Files in this repo importing them:`, listOf(impact.consumerFiles));
        }
        const imports = local.platform[file];
        if (imports?.length) {
          lines.push(`Platform imports of this file:`, listOf(imports));
        }
        return lines.join('\n');
      });
      return { content: [{ type: 'text' as const, text: sections.join('\n\n') }] };
    },
  );
}
