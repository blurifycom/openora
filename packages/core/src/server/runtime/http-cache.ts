import { Hono } from 'hono';
import { etag } from 'hono/etag';
import type { CreateAppConfig } from './boot-config.js';

export const PUBLIC_HTTP_CACHE_PATHS = ['/cms/pages', '/gaming/games'] as const;

const DEFAULT_HTTP_CACHE_MAX_AGE_SECONDS = 30;
const DEFAULT_HTTP_CACHE_STALE_WHILE_REVALIDATE_SECONDS = 60;

export function mountHttpCache(app: Hono, httpCache: Exclude<CreateAppConfig['httpCache'], false>) {
  const cachePaths = httpCache?.paths ?? [
    ...PUBLIC_HTTP_CACHE_PATHS,
    ...(httpCache?.additionalPaths ?? []),
  ];
  const maxAgeSeconds = httpCache?.maxAgeSeconds ?? DEFAULT_HTTP_CACHE_MAX_AGE_SECONDS;
  const staleWhileRevalidateSeconds = httpCache?.maxAgeSeconds
    ? maxAgeSeconds * 2
    : DEFAULT_HTTP_CACHE_STALE_WHILE_REVALIDATE_SECONDS;
  const etagMiddleware = etag();
  app.use('/*', async (c, next) => {
    const isCacheablePath = cachePaths.some(
      (path) => c.req.path === path || c.req.path.startsWith(`${path}/`),
    );
    const isCacheableMethod = c.req.method === 'GET' || c.req.method === 'HEAD';
    const isCacheable = isCacheableMethod && isCacheablePath;
    if (isCacheable) {
      await etagMiddleware(c, next);
    } else {
      await next();
    }
    const isEventStream = (c.res.headers.get('content-type') ?? '').includes('text/event-stream');
    if (isEventStream) {
      c.res.headers.set('X-Accel-Buffering', 'no');
    }
    c.res.headers.set(
      'Cache-Control',
      isCacheable
        ? `public, max-age=${maxAgeSeconds}, stale-while-revalidate=${staleWhileRevalidateSeconds}`
        : isEventStream
          ? 'no-store, no-transform'
          : 'no-store',
    );
  });
}
