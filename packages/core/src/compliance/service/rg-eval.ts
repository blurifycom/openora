import { RG_FLAG_THRESHOLD_PCT } from '@openora/core/contracts';
import type { LimitThresholdDetail } from '../contract/index.js';

export function thresholdPct(actual: number, limit: number): number {
  if (limit <= 0) {
    return actual > 0 ? 100 : 0;
  }
  return (actual / limit) * 100;
}

export function isAtThreshold(actual: number, limit: number): boolean {
  return isPctAtThreshold(thresholdPct(actual, limit));
}

function isPctAtThreshold(pct: number): boolean {
  return pct >= RG_FLAG_THRESHOLD_PCT;
}

export type LimitReading = { kind: 'read'; detail: LimitThresholdDetail } | { kind: 'unknown' };

export type LimitTypeVerdict =
  | { kind: 'raise'; detail: LimitThresholdDetail }
  | { kind: 'clear' }
  | { kind: 'keep' };

export function limitTypeVerdict(readings: readonly LimitReading[]): LimitTypeVerdict {
  const read = readings.flatMap((r) => (r.kind === 'read' ? [r.detail] : []));
  const worst = read
    .filter((detail) => isPctAtThreshold(detail.pct))
    .reduce<LimitThresholdDetail | null>(
      (top, detail) => (top === null || detail.pct > top.pct ? detail : top),
      null,
    );
  if (worst !== null) {
    return { kind: 'raise', detail: worst };
  }
  return read.length === readings.length ? { kind: 'clear' } : { kind: 'keep' };
}

export type PendingChangeStatus = 'waiting' | 'ready' | 'expired';

export function pendingChangeStatus(
  row: {
    pendingKind: string | null;
    pendingEffectiveAt: Date | null;
    pendingExpiresAt: Date | null;
  },
  now: Date,
): PendingChangeStatus | null {
  if (row.pendingKind === null || row.pendingEffectiveAt === null) {
    return null;
  }
  if (row.pendingExpiresAt !== null && now >= row.pendingExpiresAt) {
    return 'expired';
  }
  return now >= row.pendingEffectiveAt ? 'ready' : 'waiting';
}
