import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), '../lint/report-route-coverage.ts');

const CONTRACT = `export const contract = {
  get: oc.route({ method: 'GET', path: '/things/{thingId}' }),
  archive: oc.route({ method: 'POST', path: '/things/{thingId}/archive' }),
};
`;

function run(files, baseline) {
  const root = mkdtempSync(join(tmpdir(), 'route-coverage-'));
  const all = {
    'packages/core/src/demo/things/contract/index.ts': CONTRACT,
    'tools/lint/route-coverage-baseline.json': JSON.stringify(baseline),
    ...files,
  };
  for (const [path, contents] of Object.entries(all)) {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  }
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['add', '-A'], { cwd: root });
  const result = spawnSync('pnpm', ['exec', 'tsx', script, '--root', root, '--check'], {
    encoding: 'utf8',
  });
  rmSync(root, { recursive: true, force: true });
  return { code: result.status, output: result.stdout + result.stderr };
}

const E2E = 'packages/testing/src/__tests__/things.e2e.test.ts';

test('a templated path covers the route with a param segment', () => {
  const { code } = run({ [E2E]: 'const res = await client.get(`/things/${id}`);\n' }, [
    'POST /things/{thingId}/archive',
  ]);
  assert.equal(code, 0);
});

test('a path built from a same-file constant prefix covers the route', () => {
  const { code } = run(
    {
      [E2E]:
        "const THINGS = '/things';\nawait client.post(`${THINGS}/${id}/archive`);\nawait client.get(`${THINGS}/${id}?full=1`);\n",
    },
    [],
  );
  assert.equal(code, 0);
});

test('a static prefix alone does not cover a deeper route', () => {
  const { code, output } = run({ [E2E]: "await client.get('/things');\n" }, [
    'GET /things/{thingId}',
  ]);
  assert.equal(code, 1);
  assert.match(output, /POST \/things\/\{thingId\}\/archive has no e2e test/);
});

test('a request with another method does not cover the route', () => {
  const { code, output } = run(
    {
      [E2E]:
        "await client.get(`/things/${id}/archive`);\nawait app.request(`/things/${id}`, { method: 'POST' });\n",
    },
    [],
  );
  assert.equal(code, 1);
  assert.match(output, /GET \/things\/\{thingId\} has no e2e test/);
  assert.match(output, /POST \/things\/\{thingId\}\/archive has no e2e test/);
});

test('app.request without a method option counts as GET', () => {
  const { code } = run({ [E2E]: 'await app.request(`/things/${id}`);\n' }, [
    'POST /things/{thingId}/archive',
  ]);
  assert.equal(code, 0);
});

test('a path in a unit test does not count', () => {
  const { code, output } = run(
    { 'packages/core/src/demo/__tests__/things.unit.test.ts': 'get(`/things/${id}`);\n' },
    ['POST /things/{thingId}/archive'],
  );
  assert.equal(code, 1);
  assert.match(output, /GET \/things\/\{thingId\} has no e2e test/);
});

test('a baselined route that is now covered must be deleted from the baseline', () => {
  const { code, output } = run({ [E2E]: 'await client.get(`/things/${id}`);\n' }, [
    'GET /things/{thingId}',
    'POST /things/{thingId}/archive',
  ]);
  assert.equal(code, 1);
  assert.match(output, /GET \/things\/\{thingId\} is now covered or gone; delete it/);
});
