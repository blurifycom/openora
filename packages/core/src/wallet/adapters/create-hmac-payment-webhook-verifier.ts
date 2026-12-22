import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PaymentWebhookVerifier } from '@openora/core/contracts';

function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | null {
  const lowerName = name.toLowerCase();
  const match = Object.entries(headers).find(([key]) => key.toLowerCase() === lowerName);
  const raw = match?.[1];
  return Array.isArray(raw) ? (raw[0] ?? null) : (raw ?? null);
}

export function createHmacPaymentWebhookVerifier(
  secret: string | undefined,
): PaymentWebhookVerifier {
  return { verify: (rawBody, headers) => verifySignature(secret, rawBody, headers) };
}

function verifySignature(
  secret: string | undefined,
  rawBody: string,
  headers: Record<string, string | string[] | undefined>,
): boolean {
  const signature = headerValue(headers, 'x-payment-signature');
  if (!secret || !signature) {
    return false;
  }
  const provided = signature.startsWith('sha256=') ? signature.slice('sha256='.length) : signature;
  const expected = createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, providedBuf);
}
