import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  registerCatalogOverview,
  registerImpact,
  registerListAdapters,
  registerListEvents,
} from './tools.js';
import { registerListRoutes, registerCatalogTools } from './catalog-tools.js';
import { registerSourceTools } from './source-tools.js';
import { registerIntentTools } from './intent-tools.js';
import { registerDevInfra } from './infra-tools.js';

const here = dirname(fileURLToPath(import.meta.url));

const ownPackage: { version: string } = JSON.parse(
  readFileSync(join(here, '..', 'package.json'), 'utf8'),
);

const server = new McpServer({
  name: 'oss',
  version: ownPackage.version,
});

registerCatalogOverview(server);
registerListAdapters(server);
registerListRoutes(server);
registerListEvents(server);
registerCatalogTools(server);
registerSourceTools(server);
registerIntentTools(server);
registerImpact(server);
registerDevInfra(server);

const transport = new StdioServerTransport();

await server.connect(transport);
