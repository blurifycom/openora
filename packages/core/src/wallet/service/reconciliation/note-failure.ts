import { logger } from './deps.js';

export function noteFailure(
  counts: { failedChecks: string[] },
  check: string,
  context: Record<string, unknown>,
): void {
  if (!counts.failedChecks.includes(check)) {
    counts.failedChecks.push(check);
  }
  logger.error({ ...context, check }, 'reconciliation: a check failed, the run goes on');
}
