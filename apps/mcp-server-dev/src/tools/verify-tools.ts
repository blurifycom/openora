import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  moduleDir,
  owningStandards,
  scopedRules,
} from '../../../../.rulesync/hooks/_standards.mjs';
import { run, repoRoot } from '../repo.js';

const VERIFY_COMMANDS = { changed: 'pnpm verify:changed', full: 'pnpm verify' } as const;

const VERIFY_TIMEOUT_MS = 30 * 60_000;

const FAILURE_LINE_LIMIT = 80;

const FAILURE_LINE =
  /\berror\b|\bfail(?:ed|ure|s)?\b|\bERR_|[✗×]|^\s*\S+\.[cm]?[jt]sx?:\d+|\(\d+:\d+\)|:\d+:\d+/i;

function failingLines(output: string): string {
  const lines = [
    ...new Set(
      output
        .split('\n')
        .map((line) => line.trimEnd())
        .filter((line) => FAILURE_LINE.test(line)),
    ),
  ];
  const shown = lines.slice(0, FAILURE_LINE_LIMIT);
  const more =
    lines.length > FAILURE_LINE_LIMIT ? `\n(${lines.length - FAILURE_LINE_LIMIT} more lines)` : '';
  return shown.length > 0
    ? `${shown.join('\n')}${more}`
    : output.split('\n').slice(-FAILURE_LINE_LIMIT).join('\n');
}

function registerRunVerify(server: McpServer) {
  server.registerTool(
    'run-verify',
    {
      description:
        'Run the verify gate and return only its failing lines. scope=changed (default) runs pnpm verify:changed over the files changed against the merge base with origin/dev; scope=full runs the whole pnpm verify that CI runs.',
      inputSchema: {
        scope: z
          .enum(['changed', 'full'])
          .optional()
          .describe('changed (default): the changed files only. full: the whole gate.'),
      },
    },
    async ({ scope = 'changed' }) => {
      const command = VERIFY_COMMANDS[scope];
      const result = run(command, VERIFY_TIMEOUT_MS);
      const text = result.ok
        ? `[PASS] ${command}`
        : `[FAIL] ${command}\n${failingLines(result.output)}`;
      return { content: [{ type: 'text', text }] };
    },
  );
}

function registerRegen(server: McpServer) {
  server.registerTool(
    'regen',
    {
      description:
        'Run pnpm regen: drizzle-kit generate (migrations from pgTable schemas) + regenerate the catalog.',
      inputSchema: {},
    },
    async () => {
      const result = run('pnpm regen');
      return {
        content: [
          {
            type: 'text',
            text: (result.ok ? '[PASS]\n' : '[FAIL]\n') + result.output,
          },
        ],
      };
    },
  );
}

export function registerVerifyTools(server: McpServer) {
  registerRunVerify(server);
  registerRegen(server);
}

export function registerDevInfra(server: McpServer) {
  server.registerTool(
    'dev:infra',
    {
      description:
        'Start (or stop/status) the local dev infrastructure via docker compose. Boots postgres on :5432. Call this before pnpm dev or pnpm db:migrate when the database is not reachable.',
      inputSchema: {
        action: z
          .enum(['up', 'down', 'status'])
          .optional()
          .describe(
            'up (default): start containers detached. down: stop and remove. status: show running containers.',
          ),
      },
    },
    async ({ action = 'up' }) => {
      if (action === 'status') {
        const r = run('docker compose ps');
        return { content: [{ type: 'text', text: r.output || '(no output)' }] };
      }

      if (action === 'down') {
        const r = run('docker compose down');
        return { content: [{ type: 'text', text: r.ok ? 'Stopped.' : r.output }] };
      }

      const up = run('docker compose up -d');
      if (!up.ok) {
        return { content: [{ type: 'text', text: `docker compose up failed:\n${up.output}` }] };
      }

      const deadline = Date.now() + 30_000;
      let ready = false;
      while (Date.now() < deadline) {
        const probe = run('docker compose exec -T postgres pg_isready -U postgres');
        if (probe.ok) {
          ready = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 1_500));
      }

      const text = ready
        ? `Postgres is ready on :5432.\n\nNext: pnpm db:migrate (apply schema) then pnpm dev.`
        : `Containers started but postgres did not become ready within 30 s.\nRun \`docker compose logs postgres\` to investigate.`;
      return { content: [{ type: 'text', text: text }] };
    },
  );
}

export function registerWhichChecksApply(server: McpServer) {
  server.registerTool(
    'which-checks-apply',
    {
      description:
        'Which rules govern a file: the glob-scoped .rulesync rules that load for it, the owning standard from the conventions routing table, and the module directory it belongs to. Call it before editing a file you have not touched yet.',
      inputSchema: {
        path: z
          .string()
          .min(1)
          .describe('Repo-relative or absolute path, e.g. "packages/core/src/wallet/plugin.ts"'),
      },
    },
    async ({ path }) => {
      const rules = scopedRules(repoRoot, path);
      const standards = owningStandards(repoRoot, path);
      const module = moduleDir(repoRoot, path);
      const text = [
        `=== ${path} ===`,
        '--- Scoped rules ---',
        ...(rules.length > 0
          ? rules.map(({ rule, globs }) => `- ${rule}  (matches ${globs.join(', ')})`)
          : ['(none beyond the root brief)']),
        '--- Owning standard ---',
        ...(standards.length > 0
          ? standards.map((standard) => `- ${standard}`)
          : ['(none matched: read the conventions routing table)']),
        '--- Module ---',
        module ?? '(not inside a module)',
      ].join('\n');
      return { content: [{ type: 'text', text }] };
    },
  );
}
