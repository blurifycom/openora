import { createHash } from 'node:crypto';

export function normalizeUserAgent(userAgent: string | null | undefined): string {
  if (!userAgent) {
    return '';
  }
  return userAgent
    .toLowerCase()
    .replace(/(\d+)(?:\.\d+)+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function deviceHash(userAgent: string | null | undefined): string {
  return createHash('sha256').update(normalizeUserAgent(userAgent)).digest('hex');
}

export function isSameDevice(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  return normalizeUserAgent(left) === normalizeUserAgent(right);
}
