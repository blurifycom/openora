#!/usr/bin/env node
import { execSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const mode = args.includes('--check') ? 'check' : args.includes('--update') ? 'update' : 'report';
const rootFlag = args.indexOf('--root');
const repoRoot =
  rootFlag === -1
    ? join(dirname(fileURLToPath(import.meta.url)), '../..')
    : (args[rootFlag + 1] ?? '.');
const baselinePath = join(repoRoot, 'tools/lint/route-coverage-baseline.json');
const E2E_TEST = /^packages\/testing\/src\/__tests__\/[^/]+\.e2e\.test\.ts$/;
const PARAM = '{}';

const tracked = (dir: string, keep: (file: string) => boolean): string[] =>
  execSync(`git ls-files ${dir}`, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 1e8 })
    .split('\n')
    .filter((file) => file !== '' && keep(file));

const ROUTE = /(\w+):\s*oc[\s\S]{0,400}?\.route\(\{\s*method:\s*'(\w+)',\s*path:\s*'([^']+)'/g;

type Route = { name: string; method: string; path: string; contract: string };

function declaredRoutes(): Route[] {
  const contracts = tracked(
    'packages/core/src',
    (file) => file.includes('/contract/') && file.endsWith('.ts') && !file.includes('__tests__'),
  );
  return contracts.flatMap((file) => {
    const source = readFileSync(join(repoRoot, file), 'utf8');
    return [...source.matchAll(ROUTE)].map(([, name = '', method = '', path = '']) => ({
      name,
      method,
      path,
      contract: file,
    }));
  });
}

const routeId = (route: Route) => `${route.method} ${route.path}`;

const segmentsOf = (path: string): string[] =>
  (path.split(/[?#]/)[0] ?? '')
    .split('/')
    .filter(Boolean)
    .map((segment) => (/^\{[^}]*\}$|\$\{/.test(segment) ? PARAM : segment));

const STRING_CONSTANT = /\bconst\s+(\w+)\s*=\s*(?:'([^'\n]*)'|`([^`\n]*)`)/g;
const PATH_LITERAL = /'(\/[^'\s]*)'|`((?:\/|\$\{\w+\})[^`\s]*)`/g;

const VERB_CALL = /\.(get|post|put|patch|del|delete)\(\s*$/i;
const REQUEST_CALL = /(?:\.request|\bfetch)\(\s*$/;
const METHOD_OPTION = /method:\s*'(\w+)'/;
const VERBS: Record<string, string> = { del: 'DELETE' };

type Requested = { segments: string[]; method: string | null };

function requestMethod(source: string, index: number): string | null {
  const prefix = source.slice(Math.max(0, index - 80), index);
  const verb = prefix.match(VERB_CALL)?.[1]?.toLowerCase();
  if (verb) {
    return VERBS[verb] ?? verb.toUpperCase();
  }
  if (!REQUEST_CALL.test(prefix)) {
    return null;
  }
  const call = source.slice(index, source.indexOf(');', index) + 1 || index + 400);
  return call.match(METHOD_OPTION)?.[1]?.toUpperCase() ?? 'GET';
}

function requestedPaths(source: string): Requested[] {
  const constants = new Map<string, string>();
  for (const [, name = '', quoted, templated] of source.matchAll(STRING_CONSTANT)) {
    constants.set(name, quoted ?? templated ?? '');
  }
  const expand = (literal: string, depth = 0): string =>
    depth > 3
      ? literal
      : literal.replace(/^\$\{(\w+)\}/, (whole, name: string) => {
          const value = constants.get(name);
          return value === undefined ? whole : expand(value, depth + 1);
        });
  return [...source.matchAll(PATH_LITERAL)]
    .map((match) => ({
      path: expand(match[1] ?? match[2] ?? ''),
      method: requestMethod(source, match.index),
    }))
    .filter(({ path }) => path.startsWith('/'))
    .map(({ path, method }) => ({ segments: segmentsOf(path), method }));
}

const covers = (requested: Requested, route: Route, declared: string[]) =>
  (requested.method === null || requested.method === route.method.toUpperCase()) &&
  requested.segments.length === declared.length &&
  declared.every((segment, index) => segment === PARAM || segment === requested.segments[index]);

function uncoveredRoutes(routes: Route[]): Route[] {
  const requested = tracked('packages/testing/src/__tests__', (file) =>
    E2E_TEST.test(file),
  ).flatMap((file) => requestedPaths(readFileSync(join(repoRoot, file), 'utf8')));
  return routes.filter((route) => {
    const declared = segmentsOf(route.path);
    return !requested.some((path) => covers(path, route, declared));
  });
}

function printReport(routes: Route[], untouched: Route[]): void {
  const covered = routes.length - untouched.length;
  console.log(
    `[report] route coverage: ${covered}/${routes.length} routes requested by an e2e test`,
  );
  const byContract = new Map<string, Route[]>();
  for (const route of untouched) {
    byContract.set(route.contract, [...(byContract.get(route.contract) ?? []), route]);
  }
  for (const [contract, group] of [...byContract].sort((a, b) => b[1].length - a[1].length)) {
    console.log(`\n${relative('packages/core/src', contract)} (${group.length})`);
    for (const route of group) {
      console.log(`  ${route.method.padEnd(6)} ${route.path}`);
    }
  }
}

function check(untouched: Route[]): void {
  const baseline = new Set<string>(
    existsSync(baselinePath) ? (JSON.parse(readFileSync(baselinePath, 'utf8')) as string[]) : [],
  );
  const uncovered = new Set(untouched.map(routeId));
  const failures = [
    ...[...uncovered]
      .filter((id) => !baseline.has(id))
      .map((id) => `${id} has no e2e test in packages/testing/src/__tests__; add one`),
    ...[...baseline]
      .filter((id) => !uncovered.has(id))
      .map(
        (id) => `${id} is now covered or gone; delete it from ${relative(repoRoot, baselinePath)}`,
      ),
  ];
  for (const failure of failures) {
    console.error(`[route-coverage] ${failure}`);
  }
  if (failures.length > 0) {
    process.exitCode = 1;
    return;
  }
  console.log(`[route-coverage] ok: ${baseline.size} baselined uncovered routes, none new`);
}

function main(): void {
  const routes = declaredRoutes();
  const untouched = uncoveredRoutes(routes);
  if (mode === 'update') {
    const ids = [...new Set(untouched.map(routeId))].sort();
    writeFileSync(baselinePath, `${JSON.stringify(ids, null, 2)}\n`);
    console.log(`[route-coverage] baseline rewritten: ${ids.length} uncovered routes`);
    return;
  }
  if (mode === 'check') {
    check(untouched);
    return;
  }
  printReport(routes, untouched);
}

main();
