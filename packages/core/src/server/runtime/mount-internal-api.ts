import { OpenAPIHandler } from '@orpc/openapi/fetch';
import { Hono } from 'hono';
import {
  createLogger,
  withRequestContext,
  type InternalContext,
  type OssContext,
} from '../kernel/index.js';
import { type TrustedProxies } from './client-address.js';
import {
  INTERNAL_API_PREFIX,
  INTERNAL_API_SESSION_HEADERS,
  type InternalRefusalReason,
  isSignedBy,
  readSignatureHeaders,
} from './internal-api.js';
import { readBoundedBody } from './raw-body.js';
import { requestMeta } from './request-meta.js';

type InternalApiMount = {
  handler: OpenAPIHandler<OssContext>;
  secrets: readonly string[];
  audience: string;
  trustedProxies: TrustedProxies;
};

export function mountInternalApi(
  app: Hono,
  { handler, secrets, audience, trustedProxies }: InternalApiMount,
) {
  const logger = createLogger('internal-api');
  app.all(`${INTERNAL_API_PREFIX}/*`, async (c) => {
    const url = new URL(c.req.url);
    const refuse = (reason: InternalRefusalReason, service: string | null = null) => {
      logger.warn(
        { service, method: c.req.method, path: url.pathname, reason },
        'internal call refused',
      );
      return c.body(null, reason === 'body_too_large' ? 413 : 401);
    };
    if (secrets.length === 0) {
      return refuse('disabled');
    }
    const signature = readSignatureHeaders(c.req.raw.headers, Date.now());
    if (typeof signature === 'string') {
      return refuse(signature);
    }
    const body = await readBoundedBody(c.req.raw);
    if (body === undefined) {
      return refuse('body_too_large', signature.service);
    }
    const content = {
      audience,
      method: c.req.method,
      pathAndQuery: `${url.pathname}${url.search}`,
      contentType: c.req.header('content-type') ?? '',
      body,
    };
    if (!isSignedBy(signature, content, secrets)) {
      return refuse('bad_signature', signature.service);
    }
    const { headers: received, clientMeta, traceId } = requestMeta(c, trustedProxies);
    const sessionHeaders: ReadonlySet<string> = new Set(INTERNAL_API_SESSION_HEADERS);
    const headers = Object.fromEntries(
      Object.entries(received).filter(([name]) => !sessionHeaders.has(name)),
    );
    const context: InternalContext = {
      request: { headers },
      clientMeta,
      rawBody: body.toString('utf8'),
      internalCaller: signature.service,
    };
    return withRequestContext({ traceId, clientMeta }, async () => {
      const { matched, response } = await handler.handle(c.req.raw, {
        prefix: INTERNAL_API_PREFIX,
        context,
      });
      return matched ? c.newResponse(response.body, response) : c.body(null, 404);
    });
  });
}
