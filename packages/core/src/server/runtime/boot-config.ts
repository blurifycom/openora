import { Hono } from 'hono';
import { Container } from '../kernel/index.js';
import type { IgamingConfig } from '@openora/core/contracts';
import { type PluginEntry } from '../plugin-host/index.js';
import { type SelectedService } from '../plugin-host/service-placement.js';
import { resolveTrustedProxies } from './client-address.js';
import type { CoreTokenCatalog } from './core-token-catalog.js';
import { parseJobWorkers } from './job-workers.js';
import { parseInternalApiSecrets } from './internal-api.js';

export type CreateAppConfig = {
  plugins: readonly PluginEntry[];

  service: SelectedService | null;

  authSchema?: Record<string, unknown>;

  port?: number;

  cors?: false | { origins: string | readonly string[] };

  bodyLimit?: false | { maxBytes: number };

  databaseUrl?: string;

  igaming?: IgamingConfig;

  httpCache?: { paths?: string[]; additionalPaths?: string[]; maxAgeSeconds?: number } | false;

  disableHealthModule?: boolean;

  telemetry?: false;

  trustedProxies?: readonly string[];
};

export type CreatedApp = {
  app: Hono;
  container: Container<CoreTokenCatalog>;
  port: number;
  listen(): Promise<void>;
  close(): Promise<void>;
};

export function resolveCorsOrigins(cors: CreateAppConfig['cors']): string[] | undefined {
  if (cors === false) {
    return undefined;
  }
  const configured = cors?.origins ?? process.env['CORS_ORIGINS']?.split(',') ?? [];
  const origins = [configured]
    .flat()
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
  if (origins.length === 0) {
    throw new Error(
      '[create-app] No CORS origins configured. Set CORS_ORIGINS to the comma-separated ' +
        'origins of the apps that call this API (eg https://app.example.com,https://admin.example.com), ' +
        'pass `cors: { origins }`, or pass `cors: false` to send no CORS headers at all.',
    );
  }
  if (origins.includes('*')) {
    throw new Error(
      "[create-app] '*' is not a CORS origin any more. List the exact origins that call this " +
        'API, or pass `cors: false` to send no CORS headers at all.',
    );
  }
  return origins;
}

function refuseServiceManifest(): void {
  if (process.env['SERVICE_MANIFEST'] !== undefined) {
    throw new Error(
      '[create-app] SERVICE_MANIFEST is no longer read. Declare the services and the home of each ' +
        'module with defineServices in extensions.config.ts, pass ' +
        '`service: services.select(<name>)` to createApp, and unset SERVICE_MANIFEST. See ' +
        'docs/guides/split-deployment.md.',
    );
  }
}

export function resolveServiceName(service: SelectedService | null): string {
  const serviceName = process.env['SERVICE_NAME'];
  if (serviceName) {
    return serviceName;
  }
  if (service) {
    throw new Error(
      `[create-app] Service "${service.name}" is selected but SERVICE_NAME is not set. A split service needs a stable ` +
        'name of its own: it becomes the MESSAGE_BROKER consumer group, and every service sharing a ' +
        'group competes for the same events instead of each receiving a copy. Set SERVICE_NAME to a ' +
        'stable identifier for this deployment (eg SERVICE_NAME=wallet).',
    );
  }
  return 'monolith';
}

export function resolveRealtimeNamespace(
  serviceName: string,
  service: SelectedService | null,
): string {
  const namespace = process.env['REALTIME_NAMESPACE'];
  if (namespace) {
    return namespace;
  }
  if (service) {
    throw new Error(
      `[create-app] Service "${service.name}" is selected but REALTIME_NAMESPACE is not set. A split service would ` +
        'fall back to its own name, so its channels, signals, presence and session revocation ' +
        'would silently diverge from the other services of the deployment. Set REALTIME_NAMESPACE ' +
        'to the identity shared by every service of this deployment (eg REALTIME_NAMESPACE=casino).',
    );
  }
  return serviceName;
}

export function readBootEnv(config: CreateAppConfig) {
  const trustedProxies = resolveTrustedProxies(
    config.trustedProxies,
    process.env['TRUSTED_PROXIES'],
  );
  const jobWorkerSelection = parseJobWorkers(process.env['JOB_WORKERS']);
  const internalApiSecrets = parseInternalApiSecrets(process.env['INTERNAL_API_SECRETS']);
  refuseServiceManifest();

  if (config.databaseUrl) {
    process.env['DATABASE_URL'] = config.databaseUrl;
  }
  return { trustedProxies, jobWorkerSelection, internalApiSecrets };
}
