import type { Hono } from 'hono';
import {
  createCell,
  MINUTE_MS,
  CACHE,
  JOB_QUEUE,
  READINESS_CHECK_NAMES,
} from '@openora/core/contracts';
import type { Liveness, Readiness } from '@openora/core/contracts';
import type { CoreTokenCatalog } from './core-token-catalog.js';
import type { Container } from '../kernel/container.js';
import { createLogger } from '../kernel/logger.js';
import { DRIZZLE } from '../db/drizzle.service.js';

export const READINESS_CHECK_TIMEOUT_MS = 2_000;
export const READINESS_REUSE_MS = 1_000;
const FAILURE_LOG_INTERVAL_MS = MINUTE_MS;

type CheckName = (typeof READINESS_CHECK_NAMES)[number];
type Check = (timeoutMs: number) => Promise<void> | undefined;
type CheckResult = 'ok' | 'fail' | 'skipped';

const logger = createLogger('readiness');

function withTimeout(probe: Promise<void>, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('readiness check timed out')), timeoutMs);
    void probe.then(resolve, reject).finally(() => clearTimeout(timer));
  });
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

type ReadinessProbe = () => Promise<Readiness>;

function createReadinessProbe(
  container: Container<CoreTokenCatalog>,
  {
    timeoutMs = READINESS_CHECK_TIMEOUT_MS,
    reuseMs = READINESS_REUSE_MS,
  }: { timeoutMs?: number; reuseMs?: number } = {},
): ReadinessProbe {
  const checks = buildChecks(container);
  const failureLoggedAt = new Map<CheckName, number>();
  const skipLogged = new Set<CheckName>();
  const inFlight = createCell<Promise<Readiness> | undefined>(undefined);
  const last = createCell<{ at: number; report: Readiness } | undefined>(undefined);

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
    const results = await Promise.all(
      READINESS_CHECK_NAMES.map(async (name) => {
        const result = await runCheck(checks[name], timeoutMs).catch((err: unknown) => {
          noteFailure(name, err);
          return 'fail' as const;
        });
        if (result === 'skipped') {
          noteSkipped(name);
          return [];
        }
        return [[name, result] as const];
      }),
    );
    const report: Readiness['checks'] = Object.fromEntries(results.flat());
    const failed = Object.values(report).includes('fail');
    return { status: failed ? 'unavailable' : 'ok', checks: report };
  }

  return () => {
    const reusable = last.get();
    if (reusable && Date.now() - reusable.at < reuseMs) {
      return Promise.resolve(reusable.report);
    }
    const pending =
      inFlight.get() ??
      evaluate()
        .then((report) => {
          last.set({ at: Date.now(), report });
          return report;
        })
        .finally(() => inFlight.set(undefined));
    inFlight.set(pending);
    return pending;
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
