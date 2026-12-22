import { type AnyRouter } from '@orpc/server';
import { Container, createLogger, EVENT_BUS } from '../kernel/index.js';
import { MESSAGE_BROKER, JOB_QUEUE, PLATFORM_CONFIG } from '@openora/core/contracts';
import { DrizzleService, createOutboxRelay } from '../db/index.js';
import { loadPlugins } from '../plugin-host/index.js';
import { allowedTriggers } from '../mcp/index.js';
import type { CoreTokenCatalog } from './core-token-catalog.js';
import { parseJobWorkers, selectJobWorkers } from './job-workers.js';
import type { DeploymentIdentity } from './register-infrastructure.js';
import type { TokenValue } from '@openora/core/contracts';

type Logger = ReturnType<typeof createLogger>;

type PluginRegistry = Awaited<ReturnType<typeof loadPlugins<CoreTokenCatalog>>>;

type WorkerRuntime = {
  jobWorkerSelection: ReturnType<typeof parseJobWorkers>;
  jobQueue: TokenValue<typeof JOB_QUEUE>;
  drizzle: DrizzleService;
  bootLogger: Logger;
};

export function subscribeEventHandlers(
  container: Container<CoreTokenCatalog>,
  registry: PluginRegistry,
  { serviceName, realtimeNamespace }: DeploymentIdentity,
) {
  const bus = container.get(EVENT_BUS);
  for (const [event, handlers] of registry.events.getAll()) {
    for (const { handler, consumer, consumerGroup } of handlers) {
      bus.on(
        event,
        handler,
        consumerGroup
          ? { consumer, consumerGroup: `${realtimeNamespace}/${consumerGroup}` }
          : { consumer: `${serviceName}/${consumer}` },
      );
    }
  }
  subscribeAgentTriggers(container, registry);
}

function subscribeAgentTriggers(container: Container<CoreTokenCatalog>, registry: PluginRegistry) {
  const bus = container.get(EVENT_BUS);
  const triggerListeners = registry.triggers.getAll();
  if (triggerListeners.length > 0) {
    for (const trigger of allowedTriggers(container.get(PLATFORM_CONFIG).agents.triggers.topics)) {
      for (const { owner, listener } of triggerListeners) {
        bus.on(trigger.topic, (payload, envelope) => {
          if (!envelope) {
            createLogger('agent-triggers').error(
              { topic: trigger.topic, owner },
              'agent trigger dropped - the event arrived without its envelope',
            );
            return;
          }
          return listener(trigger, payload, envelope);
        });
      }
    }
  }
}

export function buildRouters(
  container: Container<CoreTokenCatalog>,
  registry: PluginRegistry,
  { internalApiSecrets, bootLogger }: { internalApiSecrets: readonly string[]; bootLogger: Logger },
) {
  const router = [...registry.routers.getAll()].reduce<Record<string, AnyRouter>>(
    (routers, [namespace, factory]) => {
      if (namespace in routers) {
        throw new Error(`Router namespace "${namespace}" is registered by more than one plugin`);
      }
      return { ...routers, [namespace]: factory(container) as AnyRouter };
    },
    {},
  );
  const internalRouter: Record<string, AnyRouter> = Object.fromEntries(
    [...registry.routers.getInternal()].map(
      ([namespace, factory]) => [namespace, factory(container) as AnyRouter] as const,
    ),
  );
  if (Object.keys(internalRouter).length > 0 && internalApiSecrets.length === 0) {
    bootLogger.warn(
      { namespaces: Object.keys(internalRouter) },
      'INTERNAL_API_SECRETS is unset: every /internal/v1 request is refused',
    );
  }
  return { router, internalRouter };
}

export function startWorkers(
  container: Container<CoreTokenCatalog>,
  registry: PluginRegistry,
  { jobWorkerSelection, jobQueue, drizzle, bootLogger }: WorkerRuntime,
) {
  const workers = selectJobWorkers(registry.jobs.getAll(), jobWorkerSelection);
  if (jobWorkerSelection !== null) {
    const queuesOf = (list: typeof workers.consumed) => [...new Set(list.map((w) => w.queue))];
    bootLogger.info(
      {
        consumed: queuesOf(workers.consumed),
        skipped: queuesOf(workers.skipped),
        idleExclusions: workers.idleExclusions,
      },
      'JOB_WORKERS active',
    );
  }
  for (const registration of workers.consumed) {
    jobQueue.registerWorker(registration);
  }

  const relay = createOutboxRelay(drizzle.db, container.get(MESSAGE_BROKER), {
    onError: (err) => createLogger('outbox-relay').error({ err }, 'outbox drain failed'),
  });
  relay.start();
  container.onDispose(() => relay.stop());
}
