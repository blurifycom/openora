import {
  Container,
  createBullMqJobQueue,
  noopScheduledJobObserver,
  createRedisCache,
  createRedisRateLimiter,
  createRedisStreamsBroker,
  streamStartIdFromEnv,
  createRedisPubSubRealtimeTransport,
  createSseClientAuthorizer,
  createEventBus,
  createLogger,
  createRedisClient,
  EVENT_BUS,
} from '../kernel/index.js';
import {
  MESSAGE_BROKER,
  JOB_QUEUE,
  SCHEDULED_JOB_OBSERVER,
  OUTBOX,
  ADMIN_PERMISSION_RESOLVER,
  ADMIN_SECURITY_POLICY,
  ACCOUNT_READER,
  playerIdsOf,
  IDENTITY_READER,
  RATE_LIMITER,
  CACHE,
  REALTIME_TRANSPORT,
  REALTIME_CLIENT_AUTHORIZER,
  IGAMING_CONFIG,
  PLATFORM_CONFIG,
} from '@openora/core/contracts';
import {
  createDrizzleService,
  DRIZZLE,
  createDrizzleOutboxWriter,
  createDrizzleProcessedEventLog,
} from '../db/index.js';
import {
  createAdminGuard,
  ADMIN_GUARD,
  AUTH_SESSION,
  REMOTE_SESSION_RESOLVER,
} from '../auth/index.js';
import { type SelectedService } from '../plugin-host/service-placement.js';
import { startMetrics } from '../observability/metrics-provider.js';
import { loadPlatformConfig, resolvePlatformConfigPath } from '../kernel/platform-config-loader.js';
import type { CoreTokenCatalog } from './core-token-catalog.js';
import type { CreateAppConfig } from './boot-config.js';

export type DeploymentIdentity = {
  serviceName: string;
  realtimeNamespace: string;
  service: SelectedService | null;
};

export function registerCoreInfrastructure(container: Container<CoreTokenCatalog>) {
  container.register(DRIZZLE, () => {
    const svc = createDrizzleService();
    container.onDispose(() => svc.dispose());
    return svc;
  });
  container.register(OUTBOX, () => createDrizzleOutboxWriter());
  container.register(EVENT_BUS, (c) =>
    createEventBus({
      broker: c.get(MESSAGE_BROKER),
      outbox: c.get(OUTBOX),
      processedEvents: createDrizzleProcessedEventLog({ db: c.get(DRIZZLE).db }),
      logger: createLogger('event-bus'),
    }),
  );
  const metricsRuntime = startMetrics();
  if (metricsRuntime) {
    container.onDispose(() => metricsRuntime.shutdown());
  }
}

export function registerSeams(
  container: Container<CoreTokenCatalog>,
  identity: DeploymentIdentity,
) {
  container.register(SCHEDULED_JOB_OBSERVER, () => noopScheduledJobObserver);
  const redisUrl = process.env['REDIS_URL'];
  if (redisUrl) {
    registerRedisSeams(container, redisUrl, identity);
  }
}

function registerRedisSeams(
  container: Container<CoreTokenCatalog>,
  redisUrl: string,
  { serviceName, realtimeNamespace, service }: DeploymentIdentity,
) {
  container.register(JOB_QUEUE, (c) => {
    const q = createBullMqJobQueue(redisUrl, () => c.get(SCHEDULED_JOB_OBSERVER));
    container.onDispose(() => q.close());
    return q;
  });
  const redis = createRedisClient(redisUrl);
  container.onDispose(() => redis.close());
  container.register(RATE_LIMITER, () => createRedisRateLimiter({ client: redis }));
  container.register(CACHE, () => createRedisCache({ client: redis }));
  container.register(MESSAGE_BROKER, () => {
    const broker = createRedisStreamsBroker(redis, {
      serviceName,
      startId: streamStartIdFromEnv(process.env['EVENT_BUS_START_ID'], service !== null),
    });
    container.onDispose(() => broker.close());
    return broker;
  });
  container.register(REALTIME_TRANSPORT, () => {
    const transport = createRedisPubSubRealtimeTransport(redis, realtimeNamespace);
    container.onDispose(() => transport.close());
    return transport;
  });
  container.register(REALTIME_CLIENT_AUTHORIZER, () => createSseClientAuthorizer());
}

export function registerHostServices(
  container: Container<CoreTokenCatalog>,
  config: CreateAppConfig,
) {
  container.register(ADMIN_GUARD, (c) =>
    createAdminGuard({
      drizzle: c.get(DRIZZLE),
      sessions: c.has(REMOTE_SESSION_RESOLVER) ? undefined : c.get(AUTH_SESSION),
      permissionResolver: c.has(ADMIN_PERMISSION_RESOLVER)
        ? c.get(ADMIN_PERMISSION_RESOLVER)
        : undefined,
      events: c.get(EVENT_BUS),
      identityReader: c.has(ACCOUNT_READER)
        ? playerIdsOf(c.get(ACCOUNT_READER), createLogger('create-app'))
        : c.has(IDENTITY_READER)
          ? c.get(IDENTITY_READER)
          : undefined,
      securityPolicy: c.has(ADMIN_SECURITY_POLICY) ? c.get(ADMIN_SECURITY_POLICY) : undefined,
      accounts: c.has(ACCOUNT_READER) ? c.get(ACCOUNT_READER) : undefined,
    }),
  );
  if (config.igaming) {
    const igaming = config.igaming;
    container.register(IGAMING_CONFIG, () => igaming);
  }
  container.register(PLATFORM_CONFIG, () => loadPlatformConfig(resolvePlatformConfigPath()));
}
