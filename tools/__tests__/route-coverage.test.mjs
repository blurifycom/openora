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

function run(files, baseline, untracked = {}) {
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
  for (const [path, contents] of Object.entries(untracked)) {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  }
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

test('a path that no request sends does not cover any route', () => {
  const { code, output } = run(
    {
      [E2E]:
        'expect(body.next).toBe(`/things/${id}`);\nawait client.post(`/things/${id}/archive`);\n',
    },
    [],
  );
  assert.equal(code, 1);
  assert.match(output, /GET \/things\/\{thingId\} has no e2e test/);
});

test('a path constant passed to a request covers the route with that method', () => {
  const { code, output } = run(
    { [E2E]: 'const THING = `/things/${id}`;\nawait client.delete(THING);\n' },
    ['POST /things/{thingId}/archive'],
  );
  assert.equal(code, 1);
  assert.match(output, /GET \/things\/\{thingId\} has no e2e test/);
  const { code: covered } = run(
    { [E2E]: 'const THING = `/things/${id}`;\nawait client.get(THING);\n' },
    ['POST /things/{thingId}/archive'],
  );
  assert.equal(covered, 0);
});

test('a table entry with a method and a path covers the route', () => {
  const { code } = run(
    { [E2E]: "const probes = [{ method: 'POST', path: `/things/${id}/archive` }];\n" },
    ['GET /things/{thingId}'],
  );
  assert.equal(code, 0);
});

test('a contract whose route sits past a long input schema is still declared', () => {
  const schema = Array.from({ length: 40 }, (_, index) => `field${index}: z.string()`).join(', ');
  const { code, output } = run(
    {
      'packages/core/src/demo/things/contract/index.ts': `${CONTRACT}export const late = {
  rename: oc
    .input(z.object({ ${schema} }))
    .route({ method: 'PATCH', path: '/things/{thingId}/name' }),
};
`,
    },
    ['GET /things/{thingId}', 'POST /things/{thingId}/archive'],
  );
  assert.equal(code, 1);
  assert.match(output, /PATCH \/things\/\{thingId\}\/name has no e2e test/);
});

test('a contract with no literal route fails loudly', () => {
  const { code, output } = run(
    {
      'packages/core/src/demo/things/contract/index.ts': `${CONTRACT}export const broken = {
  rename: oc.route({ method: METHOD, path: '/things/{thingId}/name' }),
};
`,
    },
    ['GET /things/{thingId}', 'POST /things/{thingId}/archive'],
  );
  assert.notEqual(code, 0);
  assert.match(output, /contract rename declares no literal \.route\(\{ method, path \}\)/);
});

test('an e2e test not yet added to git still counts', () => {
  const { code } = run({}, ['POST /things/{thingId}/archive'], {
    [E2E]: 'await client.get(`/things/${id}`);\n',
  });
  assert.equal(code, 0);
});

test('a request to a literal sibling route does not cover the param route', () => {
  const { code, output } = run(
    {
      'packages/core/src/demo/things/contract/index.ts': `${CONTRACT.replace('};\n', '')}  search: oc.route({ method: 'GET', path: '/things/search' }),\n};\n`,
      [E2E]: "await client.get('/things/search');\n",
    },
    ['POST /things/{thingId}/archive'],
  );
  assert.equal(code, 1);
  assert.match(output, /GET \/things\/\{thingId\} has no e2e test/);
});
