import { Hono } from 'hono';
import { serve, type ServerType } from '@hono/node-server';
import { createContainer, createLogger, type Container } from '../kernel/index.js';
import { createCell, JOB_QUEUE, MCP_KERNEL } from '@openora/core/contracts';
import { DRIZZLE } from '../db/index.js';
import { startTelemetry } from './telemetry.js';
import type { CoreTokenCatalog } from './core-token-catalog.js';
import {
  readBootEnv,
  resolveCorsOrigins,
  resolveRealtimeNamespace,
  resolveServiceName,
} from './boot-config.js';
import type { CreateAppConfig, CreatedApp } from './boot-config.js';
import { loadAppPlugins, sealBoot } from './boot-plugins.js';
import { createHttpApp } from './http-app.js';
import { loadMcpTransport } from './mcp-transport.js';
import {
  registerCoreInfrastructure,
  registerHostServices,
  registerSeams,
} from './register-infrastructure.js';
import { buildRouters, startWorkers, subscribeEventHandlers } from './start-workers.js';

export type { CreateAppConfig, CreatedApp } from './boot-config.js';
export { reportServerFault } from './http-app.js';

export async function createApp(
  config: CreateAppConfig,
  configure?: (container: Container<CoreTokenCatalog>) => void | Promise<void>,
): Promise<CreatedApp> {
  const container = createContainer<CoreTokenCatalog>();
  try {
    return await bootApp(container, config, configure);
  } catch (err) {
    await container
      .dispose()
      .catch((disposeErr: unknown) =>
        createLogger('create-app').error({ err: disposeErr }, 'closing a failed boot failed'),
      );
    throw err;
  }
}

async function bootApp(
  container: Container<CoreTokenCatalog>,
  config: CreateAppConfig,
  configure?: (container: Container<CoreTokenCatalog>) => void | Promise<void>,
) {
  const { trustedProxies, jobWorkerSelection, internalApiSecrets } = readBootEnv(config);
  const { service } = config;
  registerCoreInfrastructure(container);
  const serviceName = resolveServiceName(service);
  const realtimeNamespace = resolveRealtimeNamespace(serviceName, service);
  const identity = { serviceName, realtimeNamespace, service };
  registerSeams(container, identity);
  registerHostServices(container, config);

  const corsOrigins = resolveCorsOrigins(config.cors);

  const bootLogger = createLogger('create-app');
  const loaded = await loadAppPlugins(container, config, { serviceName, bootLogger });
  await configure?.(container);
  await sealBoot(container, loaded);
  const { registry } = loaded;

  subscribeEventHandlers(container, registry, identity);
  const drizzle = container.get(DRIZZLE);
  const jobQueue = container.get(JOB_QUEUE);
  const routers = buildRouters(container, registry, { internalApiSecrets, bootLogger });
  const mcpTransport = await loadMcpTransport(container, container.get(MCP_KERNEL));
  startWorkers(container, registry, { jobWorkerSelection, jobQueue, drizzle, bootLogger });
  startTelemetry(container, config.telemetry);

  const app = createHttpApp(container, config, {
    ...routers,
    internalApiSecrets,
    serviceName,
    trustedProxies,
    mcpTransport,
    corsOrigins,
  });
  return createdApp(app, container, config.port);
}

function createdApp(
  app: Hono,
  container: Container<CoreTokenCatalog>,
  configuredPort: number | undefined,
): CreatedApp {
  const port = configuredPort ?? Number(process.env['PORT_API'] ?? 3001);
  const server = createCell<ServerType | undefined>(undefined);

  return {
    app,
    container,
    port,
    async listen() {
      server.set(serve({ fetch: app.fetch, port }));
      process.stdout.write(`API listening on :${port}\n`);
    },
    async close() {
      server.get()?.close();
      await container.dispose();
    },
  };
}
