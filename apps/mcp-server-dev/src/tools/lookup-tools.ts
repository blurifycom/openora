import pg from 'pg';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  listAllModules,
  contractFiles,
  extractDeclaration,
  repoRoot,
  repoPath,
  walkFiles,
} from '../repo.js';

function resolveDatabaseUrl(): string {
  return process.env['DATABASE_URL'] ?? 'postgresql://postgres:postgres@localhost:5432/oss_igaming';
}

const READONLY_SQL_PREFIXES = ['select', 'with', 'explain', 'show', 'table', 'values'];

function registerGetDrizzleSchema(server: McpServer) {
  server.registerTool(
    'get-drizzle-schema',
    {
      description:
        'Return the Drizzle table definitions (pgTable) across all modules. Pass a module name to scope to one. Source of truth for the DB shape - read this instead of grepping schema files.',
      inputSchema: {
        module: z.string().optional().describe('Module name (kebab-case) to scope to'),
        response_format: z
          .enum(['concise', 'detailed'])
          .optional()
          .describe('concise (default): table names + columns. detailed: full pgTable source.'),
      },
    },
    async ({ module: mod, response_format }) => {
      const detailed = response_format === 'detailed';
      const all = listAllModules();
      const modules = mod ? all.filter((m) => m.name === mod) : all;
      if (mod && modules.length === 0) {
        return {
          content: [
            {
              type: 'text',
              text: `Module "${mod}" not found. Run list-modules to see available modules.`,
            },
          ],
        };
      }
      const parts: string[] = [];
      for (const { group, name, dir } of modules) {
        const schemaFile = join(dir, 'schema', 'index.ts');
        if (!existsSync(schemaFile)) {
          continue;
        }
        const src = readFileSync(schemaFile, 'utf8');
        const tables = [...src.matchAll(/export const (\w+)\s*=\s*pgTable\(\s*'([^']+)'/g)];
        if (tables.length === 0) {
          continue;
        }
        if (detailed) {
          parts.push(`=== ${group}/${name} (src/schema/index.ts) ===\n${src.trim()}`);
        } else {
          const summary = tables.map(
            ([, constName, tableName]) => `  ${constName} -> '${tableName}'`,
          );
          parts.push(`${group}/${name}:\n${summary.join('\n')}`);
        }
      }
      const text = parts.join('\n\n') || 'No Drizzle tables found.';
      return {
        content: [
          {
            type: 'text',
            text: detailed
              ? text
              : `${text}\n\n(Pass response_format: "detailed" for full pgTable source, or scope with module.)`,
          },
        ],
      };
    },
  );
}

function registerProposeTableChange(server: McpServer) {
  server.registerTool(
    'propose-table-change',
    {
      description:
        'Check a proposed Drizzle table name for collisions across all module schemas before you add a pgTable. Returns [OK] or [COLLISION] with the owning module.',
      inputSchema: {
        table: z.string().describe("snake_case pgTable name, e.g. 'tournament_entry'"),
      },
    },
    async ({ table }) => {
      const want = table.trim();
      for (const { group, name, dir } of listAllModules()) {
        const schemaFile = join(dir, 'schema', 'index.ts');
        if (!existsSync(schemaFile)) {
          continue;
        }
        const src = readFileSync(schemaFile, 'utf8');
        for (const [, tableName] of src.matchAll(/pgTable\(\s*'([^']+)'/g)) {
          if (tableName === want) {
            return {
              content: [
                {
                  type: 'text',
                  text: `[COLLISION] Table '${want}' already defined in packages/core/src/${group === name ? name : `${group}/${name}`}/schema/index.ts. Pick a different name or add a column to the existing table.`,
                },
              ],
            };
          }
        }
      }
      return {
        content: [
          {
            type: 'text',
            text: `[OK] Table name '${want}' is available. Add the pgTable to your module's schema/index.ts, then run pnpm regen to generate the migration.`,
          },
        ],
      };
    },
  );
}

function registerSchemaGet(server: McpServer) {
  server.registerTool(
    'schema-get',
    {
      description:
        'Find a Zod domain schema by name and return its definition with file location. Searches packages/contracts/*.',
      inputSchema: {
        name: z.string().describe('Schema name, e.g. "WalletBalance" or "WalletBalanceSchema"'),
      },
    },
    async ({ name }) => {
      const candidates = name.endsWith('Schema') ? [name] : [`${name}Schema`, name];
      const files = contractFiles();
      for (const file of files) {
        const src = readFileSync(file, 'utf8');
        for (const cand of candidates) {
          const decl = extractDeclaration(src, cand);
          if (decl) {
            const rel = file.replace(`${repoRoot}/`, '');
            return {
              content: [{ type: 'text', text: `${rel}:${decl.line}\n\n${decl.code}` }],
            };
          }
        }
      }
      const names = new Set<string>();
      for (const file of files) {
        for (const m of readFileSync(file, 'utf8').matchAll(/export const (\w+Schema)\b/g)) {
          names.add(m[1] ?? '');
        }
      }
      const list = [...names].sort().join(', ');
      return {
        content: [
          { type: 'text', text: `Schema "${name}" not found.\n\nAvailable schemas:\n${list}` },
        ],
      };
    },
  );
}

function registerDocsSearch(server: McpServer) {
  server.registerTool(
    'docs-search',
    {
      description:
        'Search markdown docs, README, and root AGENTS.md for a keyword. Returns matching lines with locations.',
      inputSchema: {
        query: z.string().describe('Case-insensitive substring to search for'),
        limit: z.number().optional().describe('Max matching lines to return (default 60)'),
      },
    },
    async ({ query, limit }) => {
      const max = limit ?? 60;
      const roots = [repoPath('docs'), repoPath('packages'), repoPath('apps')];
      const files = new Set<string>([repoPath('README.md'), repoPath('AGENTS.md')]);
      for (const root of roots) {
        for (const f of walkFiles(root, '.md')) {
          files.add(f);
        }
      }

      const needle = query.toLowerCase();
      const hits: string[] = [];
      for (const file of [...files].sort()) {
        if (!existsSync(file)) {
          continue;
        }
        const lines = readFileSync(file, 'utf8').split('\n');
        const rel = file.replace(`${repoRoot}/`, '');
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i] ?? '';
          if (line.toLowerCase().includes(needle)) {
            hits.push(`${rel}:${i + 1}: ${line.trim()}`);
            if (hits.length >= max) {
              break;
            }
          }
        }
        if (hits.length >= max) {
          break;
        }
      }
      return {
        content: [
          {
            type: 'text',
            text:
              hits.length > 0
                ? `${hits.length} match(es) for "${query}":\n${hits.join('\n')}`
                : `No docs match "${query}".`,
          },
        ],
      };
    },
  );
}

function registerDbQueryReadonly(server: McpServer) {
  server.registerTool(
    'db-query-readonly',
    {
      description:
        'Run a read-only SQL query against the dev database (wrapped in a READ ONLY transaction). Only SELECT/WITH/EXPLAIN/SHOW/TABLE/VALUES are allowed; results capped at 200 rows.',
      inputSchema: { sql: z.string().describe('A single read-only SQL statement') },
    },
    async ({ sql }) => {
      const trimmed = sql.trim().replace(/;\s*$/, '');
      const lower = trimmed.toLowerCase();
      if (trimmed.includes(';')) {
        return {
          content: [{ type: 'text', text: 'Only a single statement is allowed (no `;`).' }],
        };
      }
      if (!READONLY_SQL_PREFIXES.some((p) => lower.startsWith(p))) {
        return {
          content: [
            {
              type: 'text',
              text: `Read-only queries only. Allowed prefixes: ${READONLY_SQL_PREFIXES.join(', ')}.`,
            },
          ],
        };
      }
      const client = new pg.Client({ connectionString: resolveDatabaseUrl() });
      try {
        await client.connect();
        await client.query('BEGIN TRANSACTION READ ONLY');
        await client.query("SET LOCAL statement_timeout = '10s'");
        const res = await client.query(trimmed);
        await client.query('ROLLBACK');
        const rows = res.rows.slice(0, 200);
        const text =
          rows.length === 0
            ? '(0 rows)'
            : `${res.rowCount} row(s)${res.rowCount && res.rowCount > 200 ? ' (showing 200)' : ''}:\n${JSON.stringify(rows, null, 2)}`;
        return { content: [{ type: 'text', text }] };
      } catch (e: unknown) {
        return { content: [{ type: 'text', text: `Query failed: ${(e as Error).message}` }] };
      } finally {
        await client.end().catch(() => undefined);
      }
    },
  );
}

export function registerLookupTools(server: McpServer) {
  registerGetDrizzleSchema(server);
  registerProposeTableChange(server);
  registerSchemaGet(server);
  registerDocsSearch(server);
  registerDbQueryReadonly(server);
}
