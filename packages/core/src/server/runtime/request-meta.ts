import { type Context } from 'hono';
import { extractClientMeta } from '../kernel/index.js';
import { randomUUID } from 'node:crypto';
import { applyClientAddress, type TrustedProxies } from './client-address.js';

function headersToRecord(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

export function requestMeta(c: Context, trustedProxies: TrustedProxies) {
  const headers = headersToRecord(c.req.raw.headers);
  const remoteAddress = (c.env as { incoming?: { socket?: { remoteAddress?: string } } })?.incoming
    ?.socket?.remoteAddress;
  applyClientAddress(headers, remoteAddress, trustedProxies);
  return {
    headers,
    clientMeta: extractClientMeta(headers),
    traceId: headers['x-trace-id'] ?? randomUUID(),
  };
}
