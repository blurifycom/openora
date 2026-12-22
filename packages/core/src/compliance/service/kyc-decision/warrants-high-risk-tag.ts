import type { KycRiskSignals } from '@openora/core/contracts';

const HIGH_RISK_SIGNAL_KEYS = [
  'duplicateDeviceDetected',
  'highRiskCountryDetected',
] as const satisfies ReadonlyArray<keyof KycRiskSignals>;

export function warrantsHighRiskTag(signals: KycRiskSignals): boolean {
  return HIGH_RISK_SIGNAL_KEYS.some((key) => signals[key]);
}
