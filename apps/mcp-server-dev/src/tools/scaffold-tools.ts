import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { run } from '../repo.js';

const reply = ({ ok, output }: ReturnType<typeof run>) => ({
  content: [{ type: 'text' as const, text: output || (ok ? 'Done.' : 'Failed.') }],
});

function registerScaffoldModule(server: McpServer) {
  server.registerTool(
    'scaffold-module',
    {
      description: 'Scaffold a new business module under packages/core/src/<domain>/<name>.',
      inputSchema: {
        domain: z.string().describe('Owning domain dir under packages/core/src (kebab-case)'),
        name: z.string().describe('Module name (kebab-case)'),
      },
    },
    async ({ domain, name }) => {
      const result = run(`pnpm gen module ${domain} ${name}`);
      return reply(result);
    },
  );
}

function registerScaffoldPlugin(server: McpServer) {
  server.registerTool(
    'scaffold-plugin',
    {
      description: 'Scaffold a new overlay extension under extensions/<name>.',
      inputSchema: { name: z.string() },
    },
    async ({ name }) => {
      const result = run(`pnpm gen plugin ${name}`);
      return reply(result);
    },
  );
}

function registerScaffoldRoute(server: McpServer) {
  server.registerTool(
    'scaffold-route',
    {
      description: 'Add an oRPC route stub to a module',
      inputSchema: {
        domain: z.string().describe('Owning domain dir under packages/core/src (kebab-case)'),
        module: z.string(),
        method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
        path: z.string(),
        group: z
          .string()
          .optional()
          .describe('Folder under service/, for a module that has groups'),
        access: z.enum(['admin', 'public']).default('admin').describe('public skips requireAdmin'),
      },
    },
    async ({ domain, module: mod, method, path, group = 'none', access }) => {
      const result = run(`pnpm gen route ${domain} ${mod} ${method} ${path} ${group} ${access}`);
      return reply(result);
    },
  );
}

function registerScaffoldApp(server: McpServer) {
  server.registerTool(
    'scaffold-app',
    {
      description:
        'Bootstrap a new downstream igaming consumer repo (headless api) that installs @openora/* from npm. Runs the @openora/create scaffolder (`pnpm create:app`). Does NOT run pnpm install - tell the user to run `pnpm install && pnpm db:migrate` in the new dir next.',
      inputSchema: {
        target: z
          .string()
          .describe(
            'Target directory for the new repo, relative to this OSS checkout root, e.g. "../my-igaming".',
          ),
        name: z.string().optional().describe('Project name. Defaults to the target dir basename.'),
      },
    },
    async ({ target, name }) => {
      const nameFlag = name ? ` --name ${name}` : '';
      const result = run(`pnpm create:app ${target}${nameFlag}`);
      return reply(result);
    },
  );
}

export function registerScaffoldTools(server: McpServer) {
  registerScaffoldModule(server);
  registerScaffoldPlugin(server);
  registerScaffoldRoute(server);
  registerScaffoldApp(server);
}
