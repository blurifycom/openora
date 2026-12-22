import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  registerCatalogOverview,
  registerImpact,
  registerListAdapters,
  registerListEvents,
} from '@openora/mcp/tools';
import { here, repoRoot } from './repo.js';
import { registerModuleTools } from './tools/module-tools.js';
import { registerScaffoldTools } from './tools/scaffold-tools.js';
import {
  registerVerifyTools,
  registerDevInfra,
  registerWhichChecksApply,
} from './tools/verify-tools.js';
import { registerLookupTools } from './tools/lookup-tools.js';
import { registerIntentTools, registerStart } from './tools/intent-tools.js';

const ownPackage: { version: string } = JSON.parse(
  readFileSync(join(here, '..', 'package.json'), 'utf8'),
);

const server = new McpServer({
  name: 'oss-dev',
  version: ownPackage.version,
});
registerModuleTools(server);
registerScaffoldTools(server);
registerVerifyTools(server);
registerLookupTools(server);
registerIntentTools(server);
registerDevInfra(server);
registerStart(server);
registerCatalogOverview(server, { root: repoRoot });
registerListAdapters(server, { root: repoRoot });
registerListEvents(server, { root: repoRoot });
registerImpact(server, { root: repoRoot });
registerWhichChecksApply(server);

const transport = new StdioServerTransport();

await server.connect(transport);
