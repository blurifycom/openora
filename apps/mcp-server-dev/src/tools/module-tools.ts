import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  repoPath,
  readFile,
  parseAgentsMdSection,
  listModulesFromConfig,
  findModuleDir,
  listAllModules,
  CONTRACTS_ZONE,
  ADAPTERS_ZONE,
} from '../repo.js';
import { ADAPTER_TOKEN_RE } from '../intent.js';

function registerReadAgentsMd(server: McpServer) {
  server.registerTool(
    'read-agents-md',
    {
      description: 'Read a section of the root AGENTS.md by heading name.',
      inputSchema: {
        section: z.string().optional().describe('H2 heading to read (omit for the full file)'),
      },
    },
    async ({ section }) => {
      const filePath = repoPath('AGENTS.md');
      const content = readFile(filePath);
      if (!content) {
        return { content: [{ type: 'text', text: `No AGENTS.md found at ${filePath}` }] };
      }
      const text = section
        ? parseAgentsMdSection(content, section) || `Section "${section}" not found.`
        : content;
      return { content: [{ type: 'text', text }] };
    },
  );
}

function registerListModules(server: McpServer) {
  server.registerTool(
    'list-modules',
    {
      description: 'List all registered modules/extensions from extensions.config.ts.',
      inputSchema: {},
    },
    async () => {
      const modules = listModulesFromConfig();
      if (modules.length === 0) {
        return {
          content: [
            {
              type: 'text',
              text: 'No modules registered yet (extensions.config.ts missing or empty).',
            },
          ],
        };
      }
      const lines = modules.map((m) => `- ${m.id}  (${m.path})`).join('\n');
      return { content: [{ type: 'text', text: lines }] };
    },
  );
}

function registerDescribeModule(server: McpServer) {
  server.registerTool(
    'describe-module',
    {
      description:
        'Everything you need to edit a module in one call: Drizzle tables, Zod schemas, and router surface. Prefer this over reading the files individually.',
      inputSchema: {
        name: z.string().describe('Module name (kebab-case)'),
        response_format: z
          .enum(['concise', 'detailed'])
          .optional()
          .describe(
            'concise (default): table/schema/route names only. detailed: full source of every file.',
          ),
      },
    },
    async ({ name, response_format }) => {
      const detailed = response_format === 'detailed';
      const overlayBase = repoPath('extensions', name);
      const dir = findModuleDir(name) ?? (existsSync(overlayBase) ? overlayBase : null);

      if (!dir) {
        return {
          content: [
            {
              type: 'text',
              text: `Module "${name}" not found. Run list-modules to see registered modules.`,
            },
          ],
        };
      }

      const schemaSrc = readFile(join(dir, 'schema', 'index.ts'));
      const zodSrc = readFile(join(dir, 'contract', 'index.ts'));
      const routerSrc = readFile(join(dir, 'router', 'index.ts'));
      const parts: string[] = [`=== Module: ${name} ===\n`];

      if (detailed) {
        parts.push('\n--- Drizzle tables (src/schema/index.ts) ---', schemaSrc || '(no tables)');
        parts.push(
          '\n--- Contract: Zod schemas + types (src/contract/index.ts) ---',
          zodSrc || '(empty)',
        );
        parts.push('\n--- Router ---', routerSrc || '(empty)');
      } else {
        const tables = [...schemaSrc.matchAll(/pgTable\(\s*'([^']+)'/g)].map((m) => m[1]);
        const zods = [...zodSrc.matchAll(/export const (\w+Schema)\b/g)].map((m) => m[1]);
        const routes = [...routerSrc.matchAll(/^\s{2,}(\w+):\s*os\b/gm)].map(
          (m) => `${name}.${m[1]}`,
        );
        parts.push(`\n--- Tables ---\n${tables.join(', ') || '(none)'}`);
        parts.push(`\n--- Schemas ---\n${zods.join(', ') || '(none)'}`);
        parts.push(`\n--- Routes ---\n${routes.join(', ') || '(none)'}`);
        parts.push('\n(Pass response_format: "detailed" for full source.)');
      }

      return { content: [{ type: 'text', text: parts.join('\n') }] };
    },
  );
}

function registerListRoutes(server: McpServer) {
  server.registerTool(
    'list-routes',
    {
      description: 'List all oRPC route namespaces across modules. Pass module name to filter.',
      inputSchema: { module: z.string().optional() },
    },
    async ({ module: mod }) => {
      const all = listAllModules();
      const modules = mod ? all.filter((m) => m.name === mod) : all;
      const lines: string[] = [];
      for (const { name, dir } of modules) {
        const routerFile = join(dir, 'router', 'index.ts');
        if (!existsSync(routerFile)) {
          continue;
        }
        const src = readFileSync(routerFile, 'utf8');
        const procedures = [...src.matchAll(/^\s{2,}(\w+):\s*os\b/gm)].map(
          (m) => `  ${name}.${m[1]}`,
        );
        if (procedures.length > 0) {
          lines.push(`${name}:\n${procedures.join('\n')}`);
        }
      }
      return { content: [{ type: 'text', text: lines.join('\n\n') || 'No routes defined yet.' }] };
    },
  );
}

function registerListExtensionPoints(server: McpServer) {
  server.registerTool(
    'list-extension-points',
    {
      description:
        'List the exported event types and port interfaces (adapter swap seams) across the platform.',
      inputSchema: {},
    },
    async () => {
      const parts: string[] = [];

      const schemasDir = repoPath(...CONTRACTS_ZONE, 'schemas');
      const domainFiles = readdirSync(join(schemasDir, 'events')).map((f) => join('events', f));
      const eventSources = ['events.ts', ...domainFiles].map((f) => readFile(join(schemasDir, f)));
      parts.push(
        `\n=== Domain events (domainEventSchemas from @openora/core/contracts) ===\n${eventSources.join('\n')}`,
      );

      const adaptersDir = repoPath(...ADAPTERS_ZONE);
      parts.push('\n=== Adapter interfaces (@openora/core/contracts) ===');
      if (existsSync(adaptersDir)) {
        for (const f of readdirSync(adaptersDir)) {
          if (!f.endsWith('.ts') || f === 'index.ts') {
            continue;
          }
          const src = readFileSync(join(adaptersDir, f), 'utf8');
          const interfaces = [...src.matchAll(/^export type (\w+) = \{/gm)].map((m) => m[1]);
          const tokens = [...src.matchAll(ADAPTER_TOKEN_RE)].map((m) => m[1]);
          const label = [...interfaces, ...tokens.map((t) => `${t} (token)`)].join(', ');
          if (label) {
            parts.push(`${f.replace(/\.ts$/, '')}: ${label}`);
          }
        }
      }

      return { content: [{ type: 'text', text: parts.join('\n') }] };
    },
  );
}

export function registerModuleTools(server: McpServer) {
  registerReadAgentsMd(server);
  registerListModules(server);
  registerDescribeModule(server);
  registerListRoutes(server);
  registerListExtensionPoints(server);
}
