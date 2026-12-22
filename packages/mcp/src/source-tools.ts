import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { existsSync } from 'node:fs';
import { loadCatalog, withCatalog } from './catalog.js';
import {
  findCoreSourceRoot,
  findSymbol,
  findUsages,
  outline,
  readSourceTree,
  type SourceFile,
  LINE_WIDTH,
} from './source.js';

const USAGE_LIMIT = 40;

const SYMBOL_LOCATION_LIMIT = 5;

type Source = { root: string; files: SourceFile[] };

function loadSource(): Source | string {
  const loaded = loadCatalog();
  const root = process.env['OSS_SOURCE'] ?? (loaded ? findCoreSourceRoot(loaded.path) : null);
  if (!root || !existsSync(root)) {
    return 'Platform source not found - it is read from a linked platform checkout (packages/core/src). Set OSS_SOURCE to that folder.';
  }
  return { root, files: readSourceTree(root) };
}

const textReply = (text: string) => ({ content: [{ type: 'text' as const, text }] });

const namesInput = (example: string) =>
  z
    .array(z.string().min(2))
    .min(1)
    .max(10)
    .describe(`One or more names, looked up together in one call, e.g. ${example}`);

function usagesOf(source: Source, name: string, mod?: string, includeTests?: boolean): string {
  const usages = findUsages(source.files, name, { module: mod, includeTests });
  if (usages.length === 0) {
    return `No usage of "${name}"${mod ? ` under ${mod}/` : ''}.`;
  }
  const shown = usages.slice(0, USAGE_LIMIT).map((u) => `${u.path}:${u.line}  ${u.text}`);
  const more =
    usages.length > USAGE_LIMIT
      ? `\n(${usages.length - USAGE_LIMIT} more - pass module=<folder> to narrow)`
      : '';
  return `=== ${usages.length} usages of ${name} ===\n${shown.join('\n')}${more}`;
}

function symbolOf(source: Source, name: string, file: string | undefined, maxLines: number) {
  const hits = findSymbol(source.files, name, { file });
  if (hits.length === 0) {
    return `No declaration of "${name}"${file ? ` in files matching ${file}` : ''}. Try find-usages names=["${name.split('.').pop()}"].`;
  }
  if (hits.length > SYMBOL_LOCATION_LIMIT) {
    const where = hits
      .slice(0, USAGE_LIMIT)
      .map((h) => `${h.path}:${h.line}  ${(h.body[0] ?? '').trim().slice(0, LINE_WIDTH)}`);
    if (hits.length > USAGE_LIMIT) {
      where.push(`(${hits.length - USAGE_LIMIT} more)`);
    }
    return `${hits.length} declarations of "${name}" - pass file=<path part>${name.includes('.') ? '' : ` or Owner.${name}`}:\n${where.join('\n')}`;
  }
  return hits
    .map((h) => {
      const path = `${source.root}/${h.path}`;
      const head = `--- ${path}:${h.line}-${h.line + h.body.length - 1} ---`;
      if (h.body.length <= maxLines) {
        return `${head}\n${h.body.map((l) => l.slice(0, LINE_WIDTH)).join('\n')}`;
      }
      const shape = outline(h);
      const shown = shape.slice(0, maxLines).map((l) => l.slice(0, LINE_WIDTH));
      const nextLine = shape[maxLines]?.split(':')[0];
      const rest = nextLine
        ? `${shape.length - maxLines} more outline lines; Read ${path} offset=${nextLine} limit=${h.line + h.body.length - Number(nextLine)} for the rest`
        : `Read ${path} offset=<line> limit=<n> for a part`;
      return [
        `${head} (outline: ${h.body.length} lines is over maxLines=${maxLines})`,
        ...shown,
        `... (${rest}, or raise maxLines for the whole body)`,
      ].join('\n');
    })
    .join('\n\n');
}

function registerFindUsages(server: McpServer) {
  server.registerTool(
    'find-usages',
    {
      description:
        'Find where identifiers are used: a DI token (WALLET_COMMANDS), a function, a type, an event or route id. Whole-word match over packages/core/src, comment lines and tests skipped. Returns `file:line  code`, capped. Pass every name you need in one call. Use it instead of grepping the platform source.',
      inputSchema: {
        names: namesInput('["WALLET_COMMANDS", "withdraw"]'),
        module: z
          .string()
          .optional()
          .describe('Only files under this folder, for every name, e.g. "wallet" or "promo/bonus"'),
        includeTests: z.boolean().optional().describe('Also search test files (default false)'),
      },
    },
    async ({ names, module: mod, includeTests }) => {
      const source = loadSource();
      if (typeof source === 'string') {
        return textReply(source);
      }
      const sections = [...new Set(names)].map((name) => usagesOf(source, name, mod, includeTests));
      return textReply([`(paths under ${source.root})`, ...sections].join('\n\n'));
    },
  );
}

function registerGetSymbol(server: McpServer) {
  server.registerTool(
    'get-symbol',
    {
      description:
        'Print the source of platform declarations: a function, const, schema, type, interface, class or one method with `Owner.method` (e.g. "WalletService.withdraw", "WithdrawInputSchema"). A body over maxLines comes back as a numbered outline (members, or statements and their if/throw/await lines). Pass every name you need in one call. Use it instead of grepping for the definition and reading the file around it.',
      inputSchema: {
        names: namesInput('["WalletService.withdraw", "WithdrawInputSchema"]'),
        file: z
          .string()
          .optional()
          .describe('Path substring to pick one definition, for every name, e.g. "wallet/service"'),
        maxLines: z
          .number()
          .int()
          .min(5)
          .max(400)
          .optional()
          .describe(
            'Longest body printed whole, per declaration (default 80); longer ones come back as an outline',
          ),
      },
    },
    async ({ names, file, maxLines = 80 }) => {
      const source = loadSource();
      if (typeof source === 'string') {
        return textReply(source);
      }
      const budget = SYMBOL_LOCATION_LIMIT * maxLines;
      let used = 0;
      const sections = [...new Set(names)].map((name) => {
        const section = symbolOf(source, name, file, maxLines);
        const size = section.split('\n').length;
        if (used > 0 && used + size > budget) {
          return `(${name}: skipped, it would take this reply over ${budget} lines - ask for it in another call)`;
        }
        used += size;
        return section;
      });
      return textReply(sections.join('\n\n'));
    },
  );
}

function registerGetConfigSchema(server: McpServer) {
  server.registerTool(
    'get-config-schema',
    {
      description:
        'Return the igaming-config surface: the DI token, the source file that defines it, and each configurable field with its note. Use this to learn what a consumer can configure (branding, currencies, jurisdictions, enabled modules, limits, ...).',
      inputSchema: {},
    },
    withCatalog((c) => {
      const lines: string[] = ['=== Igaming config ==='];
      lines.push(`token:  ${c.config.token}`);
      lines.push(`source: ${c.config.source}`);
      lines.push('\n--- Fields ---');
      for (const f of c.config.fields) {
        lines.push(`- ${f.key}${f.note ? `: ${f.note}` : ''}`);
      }
      return lines.join('\n');
    }),
  );
}

export function registerSourceTools(server: McpServer) {
  registerFindUsages(server);
  registerGetSymbol(server);
  registerGetConfigSchema(server);
}
