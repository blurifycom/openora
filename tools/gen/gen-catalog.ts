#!/usr/bin/env node
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { collectAgentSurface } from './catalog/agent-surface.js';
import { collectModules } from './catalog/modules.js';
import {
  collectAdapters,
  collectEvents,
  collectSchemas,
  collectConfigFields,
  collectPluginSurface,
} from './catalog/collectors.js';
import { repoRoot } from './catalog/repo.js';

const agentSurfaceInfo = collectAgentSurface();

const catalog = {
  modules: collectModules(),
  adapters: collectAdapters(),
  events: collectEvents(),
  schemas: collectSchemas(),
  config: {
    token: 'IGAMING_CONFIG',
    source: 'packages/core/src/contracts/schemas/igaming-config.ts',
    fields: collectConfigFields(),
  },
  pluginContract: collectPluginSurface(),
  agentTools: agentSurfaceInfo.tools,
  agentActions: agentSurfaceInfo.actions,
};

const docsDir = join(repoRoot, 'docs');

const catalogJson = JSON.stringify(catalog, null, 2) + '\n';

for (const dir of [docsDir, join(repoRoot, 'packages', 'mcp', 'docs')]) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'catalog.json'), catalogJson);
}

console.log(
  `[catalog] ${catalog.modules.length} modules, ${catalog.adapters.length} adapters ` +
    `(${catalog.adapters.filter((a) => a.status === 'wired').length} wired), ` +
    `${catalog.events.length} events, ${catalog.schemas.length} schemas, ` +
    `${catalog.agentTools.length} agent tools, ${catalog.agentActions.length} action types`,
);

console.log('[catalog] wrote docs/catalog.json and packages/mcp/docs/catalog.json');
