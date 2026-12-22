import { type Context } from 'hono';
import { extractClientMeta } from '../kernel/index.js';
import { randomUUID } from 'node:crypto';
import { withClientAddress, type TrustedProxies } from './client-address.js';

export function requestMeta(c: Context, trustedProxies: TrustedProxies) {
  const received: Record<string, string> = Object.fromEntries(c.req.raw.headers);
  const remoteAddress = (c.env as { incoming?: { socket?: { remoteAddress?: string } } })?.incoming
    ?.socket?.remoteAddress;
  const headers = withClientAddress(received, remoteAddress, trustedProxies);
  return {
    headers,
    clientMeta: extractClientMeta(headers),
    traceId: headers['x-trace-id'] ?? randomUUID(),
  };
}
