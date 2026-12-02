import type { Hono } from 'hono';
import { sql } from 'drizzle-orm';
import { CACHE, JOB_QUEUE } from '@openora/core/contracts';
import type { Liveness, Readiness, READINESS_CHECK_NAMES } from '@openora/core/contracts';
import type { CoreTokenCatalog } from './core-token-catalog.js';
import type { Container } from '../kernel/container.js';
import { createLogger } from '../kernel/logger.js';
import { DRIZZLE } from '../db/drizzle.service.js';

export const READINESS_CHECK_TIMEOUT_MS = 2_000;

type CheckName = (typeof READINESS_CHECK_NAMES)[number];
type Check = () => Promise<void> | undefined;

function withTimeout(run: () => Promise<void>, timeoutMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('readiness check timed out')), timeoutMs);
  });
  return Promise.race([run(), timeout]).finally(() => clearTimeout(timer));
}

function buildChecks(container: Container<CoreTokenCatalog>): Record<CheckName, Check> {
  return {
    database: () => {
      const { db } = container.get(DRIZZLE);
      return db.execute(sql`select 1`).then(() => undefined);
    },
    cache: () => (container.has(CACHE) ? container.get(CACHE).ping?.() : undefined),
    jobQueue: () => (container.has(JOB_QUEUE) ? container.get(JOB_QUEUE).ping?.() : undefined),
  };
}

async function runCheck(
  name: CheckName,
  check: Check,
  timeoutMs: number,
): Promise<'ok' | 'fail' | undefined> {
  try {
    const probe = check();
    if (probe === undefined) {
      return undefined;
    }
    await withTimeout(() => probe, timeoutMs);
    return 'ok';
  } catch (err) {
    createLogger('readiness').warn({ err, check: name }, 'readiness check failed');
    return 'fail';
  }
}

export async function evaluateReadiness(
  container: Container<CoreTokenCatalog>,
  timeoutMs: number = READINESS_CHECK_TIMEOUT_MS,
): Promise<Readiness> {
  const checks = buildChecks(container);
  const names = Object.keys(checks) as CheckName[];
  const results = await Promise.all(names.map((name) => runCheck(name, checks[name], timeoutMs)));
  const report: Readiness['checks'] = {};
  names.forEach((name, index) => {
    const result = results[index];
    if (result !== undefined) {
      report[name] = result;
    }
  });
  const failed = Object.values(report).includes('fail');
  return { status: failed ? 'unavailable' : 'ok', checks: report };
}

export function mountHealthProbes(app: Hono, container: Container<CoreTokenCatalog>): void {
  app.get('/healthz', (c) => {
    const body: Liveness = { status: 'ok' };
    c.header('Cache-Control', 'no-store');
    return c.json(body);
  });
  app.get('/readyz', async (c) => {
    const report = await evaluateReadiness(container);
    c.header('Cache-Control', 'no-store');
    return c.json(report, report.status === 'ok' ? 200 : 503);
  });
}
