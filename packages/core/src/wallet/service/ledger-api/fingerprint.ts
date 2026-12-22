import { createHash } from 'node:crypto';
import { MONEY_SCALE } from '@openora/core/contracts';
import { moneyFloorToScale } from '@openora/core/server';
import type { ReverseKey } from './find-request.js';

export const canonicalDecimal = (value: string | undefined) =>
  value === undefined ? null : moneyFloorToScale(value, MONEY_SCALE);

export function fingerprint(parts: readonly unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

export const uuid = (id: string) => id.toLowerCase();

export function reverseFingerprint(args: ReverseKey): string {
  return fingerprint([
    'reverse',
    args.providerName,
    uuid(args.userId),
    uuid(args.gameId),
    args.targetRefId,
  ]);
}
