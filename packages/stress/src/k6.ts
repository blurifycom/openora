import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BASE_URL, OUTPUT_DIR, PLAYERS_FILE } from './config.ts';

const SCRIPTS = resolve(import.meta.dirname, '../k6');
const PER_ROUTE = /^(http_req_duration|http_req_failed)\{route:(.+)\}$/;

export type RouteResult = {
  requests: number;
  failed: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
};

export type LoadResult = {
  requestsPerSecond: number;
  droppedIterations: number;
  routes: Record<string, RouteResult>;
};

type Metrics = Record<string, { values: Record<string, number> }>;

function summarize(metrics: Metrics): LoadResult {
  const valuesOf = (name: string) => metrics[name]?.values ?? {};
  const routes = Object.keys(metrics).flatMap((name) => {
    const [, metric, route] = PER_ROUTE.exec(name) ?? [];
    return metric === 'http_req_duration' && route ? [route] : [];
  });
  const toRoute = (route: string): RouteResult => {
    const duration = valuesOf(`http_req_duration{route:${route}}`);
    return {
      requests: duration['count'] ?? 0,
      failed: valuesOf(`http_req_failed{route:${route}}`)['passes'] ?? 0,
      p50: duration['p(50)'] ?? 0,
      p95: duration['p(95)'] ?? 0,
      p99: duration['p(99)'] ?? 0,
      max: duration['max'] ?? 0,
    };
  };
  return {
    requestsPerSecond: valuesOf('http_reqs')['rate'] ?? 0,
    droppedIterations: valuesOf('dropped_iterations')['count'] ?? 0,
    routes: Object.fromEntries(routes.map((route) => [route, toRoute(route)])),
  };
}

export async function runLoad(profile: string): Promise<LoadResult> {
  const summaryFile = resolve(OUTPUT_DIR, `k6-${profile}.json`);
  const log = `--log-output=file=${resolve(OUTPUT_DIR, `k6-${profile}.log`)}`;
  const child = spawn('k6', ['run', '--quiet', log, resolve(SCRIPTS, `${profile}.ts`)], {
    env: { ...process.env, BASE_URL, PLAYERS_FILE, SUMMARY_FILE: summaryFile },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const [code] = await once(child, 'exit');
  if (code !== 0) {
    throw new Error(`k6 ${profile} exited with code ${code}`);
  }
  return summarize(JSON.parse(readFileSync(summaryFile, 'utf8')));
}
