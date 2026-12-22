import { reconciliationLogger } from './deps.js';

export function noteFailure(
  counts: { failedChecks: string[] },
  check: string,
  context: Record<string, unknown>,
): void {
  if (!counts.failedChecks.includes(check)) {
    counts.failedChecks.push(check);
  }
  reconciliationLogger.error(
    { ...context, check },
    'reconciliation: a check failed, the run goes on',
  );
}
