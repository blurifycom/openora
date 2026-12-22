import type { SweepCycleSummary, SweepSummaryCell } from './deps.js';

export function countSweep(summary: SweepSummaryCell, key: keyof SweepCycleSummary, by = 1): void {
  summary.update((counts) => ({ ...counts, [key]: counts[key] + by }));
}
