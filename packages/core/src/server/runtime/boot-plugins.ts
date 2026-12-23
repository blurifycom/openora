import { Container, createLogger, setErrorReporter } from '../kernel/index.js';
import {
  AUDIT_WRITER,
  MCP_KERNEL,
  ERROR_TRACKING,
  PLATFORM_CONFIG,
  PLAYER_ACTIVITY_TRACKER,
  SESSION_IDLE_POLICY,
  TWO_FACTOR_SETUP_POLICY,
} from '@openora/core/contracts';
import { DRIZZLE } from '../db/index.js';
import {
  ADMIN_GUARD,
  createSessionResolver,
  AUTH_SESSION,
  LOCAL_SESSION_RESOLVER,
  resolveSessionChain,
  type RequestSessionResolver,
} from '../auth/index.js';
import { throttledPresence } from '../auth/throttled-presence.js';
import { loadPlugins, type PluginEntry } from '../plugin-host/index.js';
import { ADMIN_GUARD_CONTROLS } from '../plugin-host/admin-guard-controls.js';
import { importPlugin } from '../plugin-host/load-plugins.js';
import { withoutRemoteModules } from '../plugin-host/remote-modules.js';
import {
  assertServiceComplete,
  placementDrift,
  selectServiceEntries,
  type SelectedService,
  type ServiceSelection,
} from '../plugin-host/service-placement.js';
import { createMcpKernel } from '../mcp/index.js';
import { authorizeWithAdminGuard } from '../mcp/authorize.js';
import { assertDurableSeamsBound } from './assert-durable-seams.js';
import type { CoreTokenCatalog } from './core-token-catalog.js';
import type { CreateAppConfig } from './boot-config.js';

type Logger = ReturnType<typeof createLogger>;

type PluginRegistry = Awaited<ReturnType<typeof loadPlugins<CoreTokenCatalog>>>;

async function monolithEntries(
  entries: readonly PluginEntry[],
  logger: ReturnType<typeof createLogger>,
): Promise<readonly PluginEntry[]> {
  const { entries: kept, dropped } = await withoutRemoteModules(
    entries,
    importPlugin<CoreTokenCatalog>,
  );
  for (const { env, modules } of dropped) {
    logger.info({ modules }, `${env} is set: not loading these modules here`);
  }
  return kept;
}

function reportPlacement(
  plugins: readonly PluginEntry[],
  service: SelectedService,
  bootLogger: Logger,
) {
  const { unplaced, unregistered } = placementDrift(plugins, service);
  if (unplaced.length > 0) {
    throw new Error(
      `[create-app] The plugin list has module(s) no service is home to: ${unplaced.join(', ')}. ` +
        "Place each on a service in defineServices, or mark an infra overlay `kind: 'infra'`.",
    );
  }
  if (unregistered.length > 0) {
    bootLogger.info(
      { modules: unregistered },
      'placed modules missing from the plugin list are not loaded',
    );
  }
}

async function selectPlugins(
  container: Container<CoreTokenCatalog>,
  config: CreateAppConfig,
  bootLogger: Logger,
) {
  const { service } = config;
  if (service) {
    reportPlacement(config.plugins, service, bootLogger);
  }
  const selection: ServiceSelection<CoreTokenCatalog> | null = service
    ? {
        entries: config.plugins,
        service,
        readPlugin: (entry) => importPlugin(entry),
        hostControls: ADMIN_GUARD_CONTROLS,
        isBound: (port) => container.has(port),
      }
    : null;
  const plan = selection ? await selectServiceEntries(selection) : null;
  const plugins = plan ? plan.entries : await monolithEntries(config.plugins, bootLogger);
  return { selection, plan, plugins };
}

function registerSessionResolvers(
  container: Container<CoreTokenCatalog>,
  config: CreateAppConfig,
  identityIsRouteless: boolean,
) {
  container.register(AUTH_SESSION, (c) =>
    createSessionResolver(c.get(DRIZZLE), {
      ...(config.authSchema ? { schema: config.authSchema } : {}),
      readOnly: identityIsRouteless,
    }),
  );
  container.register(LOCAL_SESSION_RESOLVER, (c): RequestSessionResolver => {
    const touchLastSeen = throttledPresence((userId) =>
      c.get(PLAYER_ACTIVITY_TRACKER).touchLastSeen(userId),
    );
    return {
      resolve: (headers) =>
        resolveSessionChain(
          () => ({
            sessions: c.get(AUTH_SESSION),
            idlePolicy: c.has(SESSION_IDLE_POLICY) ? c.get(SESSION_IDLE_POLICY) : undefined,
            twoFactorPolicy: c.has(TWO_FACTOR_SETUP_POLICY)
              ? c.get(TWO_FACTOR_SETUP_POLICY)
              : undefined,
            activity: c.has(PLAYER_ACTIVITY_TRACKER) ? { touchLastSeen } : undefined,
            recordsActivity: !identityIsRouteless,
          }),
          headers,
        ),
    };
  });
}

function reportWithheld(registry: PluginRegistry, bootLogger: Logger) {
  const notConsumed = registry.withheld().reduce<Record<string, Record<string, number>>>(
    (owners, { owner, kind }) => ({
      ...owners,
      [owner]: { ...owners[owner], [kind]: (owners[owner]?.[kind] ?? 0) + 1 },
    }),
    {},
  );
  if (Object.keys(notConsumed).length > 0) {
    bootLogger.warn(
      { notConsumed },
      'these handlers run only in the service their module is home to',
    );
  }
}

export async function loadAppPlugins(
  container: Container<CoreTokenCatalog>,
  config: CreateAppConfig,
  { serviceName, bootLogger }: { serviceName: string; bootLogger: Logger },
) {
  const { service } = config;
  const { selection, plan, plugins } = await selectPlugins(container, config, bootLogger);
  const identityIsRouteless =
    service !== null && !plugins.some((entry) => entry.id === 'identity' && !entry.noRoutes);
  registerSessionResolvers(container, config, identityIsRouteless);
  if (selection) {
    bootLogger.info(
      { modules: plugins.map((e) => (e.noRoutes ? `${e.id} (required only)` : e.id)) },
      `service "${selection.service.name}" selected`,
    );
  } else {
    bootLogger.info({ serviceName }, 'no service selected, booting the monolith');
  }
  const registry = await loadPlugins(plugins, container, {
    requiredPorts: selection ? 'defer' : 'assert',
    ...(service ? { service: service.name } : {}),
    ...(plan ? { order: plan.order } : {}),
  });
  if (selection) {
    reportWithheld(registry, bootLogger);
  }
  return { registry, plan };
}

export async function sealBoot(
  container: Container<CoreTokenCatalog>,
  { registry, plan }: Awaited<ReturnType<typeof loadAppPlugins>>,
) {
  assertDurableSeamsBound(container);
  if (plan) {
    await assertServiceComplete(plan, registry.registrationOrder());
    container.get(ADMIN_GUARD);
  }

  container.closeSealedTokens();

  container.registerSealed(MCP_KERNEL, (c) =>
    createMcpKernel({
      tools: registry.mcp.getTools(),
      actions: registry.actions.getAll(),
      container: c,
      authorize: (adminId, iam) => authorizeWithAdminGuard(c.get(ADMIN_GUARD), adminId, iam),
      audit: c.has(AUDIT_WRITER) ? c.get(AUDIT_WRITER) : null,
      triggerTopics: c.get(PLATFORM_CONFIG).agents.triggers.topics,
    }),
  );

  if (container.has(ERROR_TRACKING)) {
    const tracker = container.get(ERROR_TRACKING);
    setErrorReporter((error, context) => tracker.captureException(error, context));
    container.onDispose(() => setErrorReporter(undefined));
  }
}
