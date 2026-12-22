import { OpenAPIHandler } from '@orpc/openapi/fetch';
import { OpenAPIReferencePlugin } from '@orpc/openapi/plugins';
import { implement, onError, ORPCError, type AnyRouter } from '@orpc/server';
import { ResponseHeadersPlugin } from '@orpc/server/plugins';
import { ZodToJsonSchemaConverter } from '@orpc/zod/zod4';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import { Container, createLogger, withRequestContext, type OssContext } from '../kernel/index.js';
import { AUDIT_WRITER, healthContract } from '@openora/core/contracts';
import { AUTH_SESSION, LOCAL_SESSION_RESOLVER, REMOTE_SESSION_RESOLVER } from '../auth/index.js';
import { adminMutationAudit } from './admin-mutation-audit.js';
import { type TrustedProxies } from './client-address.js';
import { mountHealthProbes } from './health-probes.js';
import { wireErrorBody } from '../kernel/wire-error-response.js';
import type { CoreTokenCatalog } from './core-token-catalog.js';
import { mountHttpCache } from './http-cache.js';
import { loadMcpTransport, mountMcpTransport } from './mcp-transport.js';
import { mountInternalApi } from './mount-internal-api.js';
import { captureRawBody } from './raw-body.js';
import { requestMeta } from './request-meta.js';
import type { CreateAppConfig } from './boot-config.js';

type AppRouters = Record<'router' | 'internalRouter', Record<string, AnyRouter>>;

type HttpRuntime = AppRouters & {
  internalApiSecrets: readonly string[];
  serviceName: string;
  trustedProxies: TrustedProxies;
  mcpTransport: Awaited<ReturnType<typeof loadMcpTransport>>;
  corsOrigins: string[] | undefined;
};

const DEFAULT_MAX_REQUEST_BODY_BYTES = 4 * 1024 * 1024;

const isCauselessUnavailable = (error: ORPCError<string, unknown>) =>
  error.code === 'SERVICE_UNAVAILABLE' && error.cause === undefined;

export function reportServerFault(error: unknown) {
  if (
    error instanceof ORPCError &&
    (error.status < 500 ||
      isCauselessUnavailable(error) ||
      (wireErrorBody(error) !== null && error.cause === undefined))
  ) {
    return;
  }
  const err = error instanceof ORPCError ? (error.cause ?? error) : error;
  createLogger('orpc').error({ err }, 'unhandled error');
}

function healthRouter(): AnyRouter {
  const os = implement(healthContract).$context<OssContext>();
  return os.router({
    ping: os.ping.handler(() => ({ status: 'ok' as const, timestamp: new Date().toISOString() })),
  }) as AnyRouter;
}

function createHandlers(
  container: Container<CoreTokenCatalog>,
  { router, internalRouter }: AppRouters,
  disableHealthModule: boolean | undefined,
) {
  const routed = disableHealthModule ? router : { ...router, health: healthRouter() };

  const handler = new OpenAPIHandler(routed, {
    plugins: [
      new OpenAPIReferencePlugin({
        docsPath: '/docs',
        specPath: '/openapi.json',
        schemaConverters: [new ZodToJsonSchemaConverter()],
      }),
      new ResponseHeadersPlugin(),
    ],
    clientInterceptors: container.has(AUDIT_WRITER)
      ? [adminMutationAudit(container.get(AUDIT_WRITER))]
      : [],
    customErrorResponseBodyEncoder: wireErrorBody,
    interceptors: [onError(reportServerFault)],
  });

  const internalHandler = new OpenAPIHandler<OssContext>(internalRouter, {
    customErrorResponseBodyEncoder: wireErrorBody,
    interceptors: [onError(reportServerFault)],
  });
  return { handler, internalHandler };
}

function mountBodyLimit(app: Hono, limit: Exclude<CreateAppConfig['bodyLimit'], false>) {
  const configuredMax = limit?.maxBytes;
  if (configuredMax !== undefined && !(Number.isSafeInteger(configuredMax) && configuredMax > 0)) {
    throw new Error(
      `[create-app] bodyLimit.maxBytes must be a positive integer, got ${String(configuredMax)}. ` +
        'Pass `bodyLimit: false` to disable the cap explicitly.',
    );
  }
  app.use(
    '/*',
    bodyLimit({
      maxSize: limit?.maxBytes ?? DEFAULT_MAX_REQUEST_BODY_BYTES,
      onError: (c) => c.json({ error: 'Payload Too Large' }, 413),
    }),
  );
}

function mountSessionContext(
  app: Hono,
  container: Container<CoreTokenCatalog>,
  {
    handler,
    trustedProxies,
  }: { handler: OpenAPIHandler<OssContext>; trustedProxies: TrustedProxies },
) {
  const remoteSessions = container.has(REMOTE_SESSION_RESOLVER)
    ? container.get(REMOTE_SESSION_RESOLVER)
    : undefined;
  if (!remoteSessions) {
    container.get(AUTH_SESSION);
  }
  const sessions = remoteSessions ?? container.get(LOCAL_SESSION_RESOLVER);

  app.use('/*', async (c, next) => {
    const { headers, clientMeta, traceId } = requestMeta(c, trustedProxies);
    const rawBody = await captureRawBody(c.req.raw);
    const { auth, sessionEndedReason, unavailable } = await sessions.resolve(c.req.raw.headers);
    const context: OssContext = {
      request: { headers },
      clientMeta,
      rawBody,
      ...(auth ? { auth } : {}),
      ...(sessionEndedReason ? { sessionEndedReason } : {}),
      ...(unavailable ? { sessionUnavailable: true } : {}),
    };

    const runHandler = async (): Promise<Response> => {
      const { matched, response } = await handler.handle(c.req.raw, { context });
      if (matched) {
        return c.newResponse(response.body, response);
      }
      await next();
      return c.res;
    };

    return withRequestContext(
      { ...(auth ? { userId: auth.userId } : {}), traceId, clientMeta: context.clientMeta },
      runHandler,
    );
  });
}

export function createHttpApp(
  container: Container<CoreTokenCatalog>,
  config: CreateAppConfig,
  {
    router,
    internalRouter,
    internalApiSecrets,
    serviceName,
    trustedProxies,
    mcpTransport,
    corsOrigins,
  }: HttpRuntime,
) {
  const { handler, internalHandler } = createHandlers(
    container,
    { router, internalRouter },
    config.disableHealthModule,
  );

  const app = new Hono();

  app.onError((err, c) => {
    if (err instanceof HTTPException) {
      return err.getResponse();
    }
    createLogger('http').error(
      { err, method: c.req.method, path: c.req.path },
      'unhandled request error',
    );
    return c.json({ error: 'Internal Server Error' }, 500);
  });

  if (!config.disableHealthModule) {
    mountHealthProbes(app, container);
  }

  mountInternalApi(app, {
    handler: internalHandler,
    secrets: internalApiSecrets,
    audience: serviceName,
    trustedProxies,
  });

  if (mcpTransport) {
    mountMcpTransport(app, mcpTransport, trustedProxies);
  }

  if (corsOrigins) {
    app.use('/*', cors({ origin: corsOrigins, credentials: true }));
  }
  if (config.bodyLimit !== false) {
    mountBodyLimit(app, config.bodyLimit);
  }

  if (config.httpCache !== false) {
    mountHttpCache(app, config.httpCache);
  }

  mountSessionContext(app, container, { handler, trustedProxies });
  return app;
}
