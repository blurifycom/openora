import type { Hono } from 'hono';
import { CACHE, JOB_QUEUE, READINESS_CHECK_NAMES } from '@openora/core/contracts';
import type { Liveness, Readiness } from '@openora/core/contracts';
import type { CoreTokenCatalog } from './core-token-catalog.js';
import type { Container } from '../kernel/container.js';
import { createLogger } from '../kernel/logger.js';
import { DRIZZLE } from '../db/drizzle.service.js';

export const READINESS_CHECK_TIMEOUT_MS = 2_000;
export const READINESS_REUSE_MS = 1_000;
const FAILURE_LOG_INTERVAL_MS = 60_000;

type CheckName = (typeof READINESS_CHECK_NAMES)[number];
type Check = (timeoutMs: number) => Promise<void> | undefined;
type CheckResult = 'ok' | 'fail' | 'skipped';

const logger = createLogger('readiness');

function withTimeout(probe: Promise<void>, timeoutMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('readiness check timed out')), timeoutMs);
  });
  return Promise.race([probe, timeout]).finally(() => clearTimeout(timer));
}

function buildChecks(container: Container<CoreTokenCatalog>): Record<CheckName, Check> {
  return {
    database: (timeoutMs) => container.get(DRIZZLE).ping(timeoutMs),
    cache: () => (container.has(CACHE) ? container.get(CACHE).ping?.() : undefined),
    jobQueue: () => (container.has(JOB_QUEUE) ? container.get(JOB_QUEUE).ping?.() : undefined),
  };
}

async function runCheck(check: Check, timeoutMs: number): Promise<CheckResult> {
  const probe = check(timeoutMs);
  if (probe === undefined) {
    return 'skipped';
  }
  await withTimeout(probe, timeoutMs);
  return 'ok';
}

export type ReadinessProbe = () => Promise<Readiness>;

export function createReadinessProbe(
  container: Container<CoreTokenCatalog>,
  {
    timeoutMs = READINESS_CHECK_TIMEOUT_MS,
    reuseMs = READINESS_REUSE_MS,
  }: { timeoutMs?: number; reuseMs?: number } = {},
): ReadinessProbe {
  const checks = buildChecks(container);
  const failureLoggedAt = new Map<CheckName, number>();
  const skipLogged = new Set<CheckName>();
  let inFlight: Promise<Readiness> | undefined;
  let last: { at: number; report: Readiness } | undefined;

  function noteFailure(name: CheckName, err: unknown): void {
    const now = Date.now();
    if (now - (failureLoggedAt.get(name) ?? 0) < FAILURE_LOG_INTERVAL_MS) {
      return;
    }
    failureLoggedAt.set(name, now);
    logger.warn({ err, check: name }, 'readiness check failed');
  }

  function noteSkipped(name: CheckName): void {
    if (skipLogged.has(name)) {
      return;
    }
    skipLogged.add(name);
    logger.warn({ check: name }, 'readiness check skipped: the bound adapter has no ping');
  }

  async function evaluate(): Promise<Readiness> {
    const report: Readiness['checks'] = {};
    await Promise.all(
      READINESS_CHECK_NAMES.map(async (name) => {
        let result: CheckResult;
        try {
          result = await runCheck(checks[name], timeoutMs);
        } catch (err) {
          noteFailure(name, err);
          result = 'fail';
        }
        if (result === 'skipped') {
          noteSkipped(name);
        } else {
          report[name] = result;
        }
      }),
    );
    const failed = Object.values(report).includes('fail');
    return { status: failed ? 'unavailable' : 'ok', checks: report };
  }

  return () => {
    if (last && Date.now() - last.at < reuseMs) {
      return Promise.resolve(last.report);
    }
    inFlight ??= evaluate()
      .then((report) => {
        last = { at: Date.now(), report };
        return report;
      })
      .finally(() => {
        inFlight = undefined;
      });
    return inFlight;
  };
}

export function mountHealthProbes(app: Hono, container: Container<CoreTokenCatalog>): void {
  const readiness = createReadinessProbe(container);
  app.get('/healthz', (c) => {
    const body: Liveness = { status: 'ok' };
    c.header('Cache-Control', 'no-store');
    return c.json(body);
  });
  app.get('/readyz', async (c) => {
    const report = await readiness();
    c.header('Cache-Control', 'no-store');
    return c.json(report, report.status === 'ok' ? 200 : 503);
  });
}
