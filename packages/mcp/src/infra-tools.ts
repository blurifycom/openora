import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { execSync } from 'node:child_process';

function runShell(cmd: string): { ok: boolean; output: string } {
  try {
    const output = execSync(cmd, { encoding: 'utf8', stdio: 'pipe', timeout: 120_000 });
    return { ok: true, output };
  } catch (e: unknown) {
    const err = e as { stdout?: Buffer; stderr?: Buffer; message: string };
    return {
      ok: false,
      output: (err.stdout?.toString() ?? '') + (err.stderr?.toString() ?? '') + err.message,
    };
  }
}

export function registerDevInfra(server: McpServer) {
  server.registerTool(
    'dev:infra',
    {
      description:
        'Start / stop / status local dev infrastructure via docker compose (postgres on :5432). Call before pnpm db:migrate or pnpm dev when the database is not reachable.',
      inputSchema: {
        action: z
          .enum(['up', 'down', 'status'])
          .optional()
          .describe(
            'up (default): start containers. down: stop and remove. status: show running containers.',
          ),
      },
    },
    async ({ action = 'up' }) => {
      if (action === 'status') {
        const r = runShell('docker compose ps');
        return { content: [{ type: 'text' as const, text: r.output || '(no output)' }] };
      }
      if (action === 'down') {
        const r = runShell('docker compose down');
        return { content: [{ type: 'text' as const, text: r.ok ? 'Stopped.' : r.output }] };
      }
      const up = runShell('docker compose up -d');
      if (!up.ok) {
        return {
          content: [{ type: 'text' as const, text: `docker compose up failed:\n${up.output}` }],
        };
      }

      const deadline = Date.now() + 30_000;
      let ready = false;
      while (Date.now() < deadline) {
        if (runShell('docker compose exec -T postgres pg_isready -U postgres').ok) {
          ready = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 1_500));
      }
      const text = ready
        ? 'Postgres is ready on :5432.\n\nNext: pnpm db:migrate then pnpm dev.'
        : 'Containers started but postgres did not become ready within 30s.\nRun `docker compose logs postgres` to investigate.';
      return { content: [{ type: 'text' as const, text: text }] };
    },
  );
}
