import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), '../lint/ratchet.ts');
const SERVICE = 'packages/core/src/demo/service/demo.service.ts';

const params = (count) =>
  Array.from({ length: count }, (_, index) => `p${index}: number`).join(', ');

const serviceSource = (paramCount) =>
  `export class DemoService {\n  constructor(${params(paramCount)}) {\n    void p0;\n  }\n}\n`;

function run(files, baseline, ...flags) {
  const root = mkdtempSync(join(tmpdir(), 'ratchet-'));
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  }
  mkdirSync(join(root, 'tools/lint'), { recursive: true });
  const baselinePath = join(root, 'tools/lint/ratchet-baseline.json');
  if (baseline) {
    writeFileSync(baselinePath, JSON.stringify(baseline));
  }
  const result = spawnSync('pnpm', ['exec', 'tsx', script, '--root', root, ...flags], {
    encoding: 'utf8',
  });
  const written = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, 'utf8')) : null;
  rmSync(root, { recursive: true, force: true });
  return { code: result.status, output: result.stdout + result.stderr, written };
}

test('--update records the offender by file, rule and qualified function name', () => {
  const { code, written } = run(
    { [SERVICE]: serviceSource(6) },
    null,
    '--update',
    '--accept-growth',
  );
  assert.equal(code, 0);
  assert.deepEqual(written, { [SERVICE]: { 'max-params:DemoService.constructor': 6 } });
});

test('passes when every offender matches its baseline value', () => {
  const { code } = run(
    { [SERVICE]: serviceSource(6) },
    { [SERVICE]: { 'max-params:DemoService.constructor': 6 } },
  );
  assert.equal(code, 0);
});

test('fails on a new offender', () => {
  const { code, output } = run({ [SERVICE]: serviceSource(5) }, {});
  assert.equal(code, 1);
  assert.match(output, /new offender .*demo\.service\.ts max-params:DemoService\.constructor = 5/);
});

test('fails when a baselined value grows', () => {
  const { code, output } = run(
    { [SERVICE]: serviceSource(7) },
    { [SERVICE]: { 'max-params:DemoService.constructor': 6 } },
  );
  assert.equal(code, 1);
  assert.match(output, /grew from 6 to 7/);
});

test('fails on a stale entry and says to delete it', () => {
  const { code, output } = run(
    { [SERVICE]: serviceSource(3) },
    { [SERVICE]: { 'max-params:DemoService.constructor': 6 } },
  );
  assert.equal(code, 1);
  assert.match(output, /stale entry .* delete it from tools\/lint\/ratchet-baseline\.json/);
});

test('ignores test files', () => {
  const { code } = run(
    {
      [SERVICE]: serviceSource(2),
      'packages/core/src/demo/__tests__/demo.unit.test.ts': serviceSource(8),
    },
    {},
  );
  assert.equal(code, 0);
});

test('fails on a contract schema file over 500 lines', () => {
  const schema = 'packages/core/src/contracts/schemas/demo.ts';
  const lines = Array.from({ length: 501 }, (_, index) => `export const v${index} = ${index};`);
  const { code, output } = run({ [schema]: `${lines.join('\n')}\n` }, {});
  assert.equal(code, 1);
  assert.match(output, /new offender .*contracts\/schemas\/demo\.ts max-lines = 501/);
});

test('--update lowers an entry but refuses to raise or add one', () => {
  const lowered = run(
    { [SERVICE]: serviceSource(5) },
    { [SERVICE]: { 'max-params:DemoService.constructor': 6 } },
    '--update',
  );
  assert.equal(lowered.code, 0);
  assert.deepEqual(lowered.written, { [SERVICE]: { 'max-params:DemoService.constructor': 5 } });
  const baseline = { [SERVICE]: { 'max-params:DemoService.constructor': 6 } };
  const raised = run({ [SERVICE]: serviceSource(7) }, baseline, '--update');
  assert.equal(raised.code, 1);
  assert.match(raised.output, /grew from 6 to 7/);
  assert.deepEqual(raised.written, baseline);
  const added = run({ [SERVICE]: serviceSource(5) }, {}, '--update');
  assert.equal(added.code, 1);
  assert.deepEqual(added.written, {});
});

const GROUPED = 'packages/core/src/demo/service/orders/place-order.ts';
const OTHER_GROUPED = 'packages/core/src/demo/service/refunds/place-order.ts';
const functionSource = (paramCount) =>
  `export function placeOrder(${params(paramCount)}) {\n  void p0;\n}\n`;
const recordedMethod = { [SERVICE]: { 'max-params:DemoService.placeOrder': 6 } };

test('--moved carries a method record to the function that replaced it', () => {
  const { code, output, written } = run(
    { [SERVICE]: serviceSource(2), [GROUPED]: functionSource(6) },
    recordedMethod,
    '--moved',
  );
  assert.equal(code, 0, output);
  assert.deepEqual(written, { [GROUPED]: { 'max-params:placeOrder': 6 } });
});

test('--moved carries the record of a file that moved into a group folder', () => {
  const moved = 'packages/core/src/demo/service/orders/demo.service.ts';
  const { code, output, written } = run(
    { [moved]: serviceSource(6) },
    { [SERVICE]: { 'max-params:DemoService.constructor': 6 } },
    '--moved',
  );
  assert.equal(code, 0, output);
  assert.deepEqual(written, { [moved]: { 'max-params:DemoService.constructor': 6 } });
});

test('--moved refuses a function that grew on the way', () => {
  const { code, output, written } = run(
    { [SERVICE]: serviceSource(2), [GROUPED]: functionSource(7) },
    recordedMethod,
    '--moved',
  );
  assert.equal(code, 1);
  assert.match(output, /placeOrder moved to .*place-order\.ts:placeOrder and grew from 6 to 7/);
  assert.deepEqual(written, recordedMethod);
});

test('--moved lists two candidates instead of choosing one', () => {
  const { code, output, written } = run(
    {
      [SERVICE]: serviceSource(2),
      [GROUPED]: functionSource(6),
      [OTHER_GROUPED]: functionSource(6),
    },
    recordedMethod,
    '--moved',
  );
  assert.equal(code, 1);
  assert.match(output, /ambiguous move .*orders\/place-order\.ts.*refunds\/place-order\.ts/);
  assert.deepEqual(written, recordedMethod);
});

test('--moved does not hand a fixed record to a new offender while the symbol is still there', () => {
  const { code, output, written } = run(
    { [SERVICE]: serviceSource(2), [GROUPED]: serviceSource(6) },
    { [SERVICE]: { 'max-params:DemoService.constructor': 6 } },
    '--moved',
  );
  assert.equal(code, 1);
  assert.match(output, /new offender/);
  assert.deepEqual(written, { [SERVICE]: { 'max-params:DemoService.constructor': 6 } });
});

const lines = (count) =>
  `${Array.from({ length: count }, (_, index) => `export const v${index} = ${index};`).join('\n')}\n`;

test('caps a file in any package, app or tool at 600 lines', () => {
  const paths = ['apps/demo/src/main.ts', 'packages/mcp/src/main.ts', 'tools/demo/run.mjs'];
  const ofLength = (count) => Object.fromEntries(paths.map((path) => [path, lines(count)]));
  assert.equal(run(ofLength(600), {}).code, 0);
  const { code, output } = run(ofLength(601), {});
  assert.equal(code, 1);
  for (const path of paths) {
    assert.ok(output.includes(`new offender ${path} max-lines = 601; split the file`), output);
  }
});

test('caps a function at 80 lines and leaves tests and generated files out', () => {
  const body = (count) => `export function run() {\n${'  void 0;\n'.repeat(count - 2)}}\n`;
  assert.equal(run({ 'tools/demo/run.mjs': body(80) }, {}).code, 0);
  const { code, output } = run({ 'tools/demo/run.mjs': body(81) }, {});
  assert.equal(code, 1);
  assert.match(output, /max-lines-per-function:run = 81; extract the steps/);
  const excluded = run(
    {
      'tools/demo/run.mjs': body(80),
      'tools/__tests__/run.test.mjs': body(81),
      'apps/demo/src/api.generated.ts': lines(601),
    },
    {},
  );
  assert.equal(excluded.code, 0, excluded.output);
});

const CONTRACT_INDEX = 'packages/core/src/demo/contract/index.ts';
const ROUTER_INDEX = 'packages/core/src/demo/router/index.ts';

test('accepts an index.ts that re-exports and composes its groups', () => {
  const { code, output } = run(
    {
      'packages/core/src/demo/index.ts': "export * from './contract/index.js';\n",
      [CONTRACT_INDEX]: `import { oc } from '@orpc/contract';
import { orders } from './orders.js';
export * from './orders.js';
export const demoContract = oc.prefix('/demo').router({ ...orders, admin: { orders } });
`,
      [ROUTER_INDEX]: `import { implement } from '@orpc/server';
import { demoContract } from '../contract/index.js';
import { createOrdersRouter, type OrdersDeps } from './orders.router.js';
export type DemoRouterDeps = OrdersDeps & OtherDeps;
export function createDemoRouter(deps: OrdersDeps) {
  const os = implement(demoContract);
  return os.router({ ...createOrdersRouter(deps) });
}
`,
    },
    {},
  );
  assert.equal(code, 0, output);
});

test('refuses declarations in an index.ts', () => {
  const { code, output } = run(
    {
      [CONTRACT_INDEX]: `export const Order = z.object({ id: z.string() });
export const demoContract = { list: oc.route({ method: 'GET' }).output(Order) };
`,
      [ROUTER_INDEX]: `export function createDemoRouter(deps) {
  return os.router({ list: os.list.handler(() => deps.list()) });
}
`,
      'packages/core/src/demo/schema/index.ts': "export const order = pgTable('order', {});\n",
    },
    {},
  );
  assert.equal(code, 1);
  assert.match(output, /demo\/contract\/index\.ts index-is-barrel = 2; move the declarations/);
  assert.match(output, /demo\/router\/index\.ts index-is-barrel = 1/);
  assert.match(output, /demo\/schema\/index\.ts index-is-barrel = 1/);
});

test('refuses a second file that exports the same name', () => {
  const first = 'packages/core/src/demo/service/demo.service.ts';
  const second = 'packages/core/src/other/service/other.service.ts';
  const { code, output } = run(
    { [first]: 'export type Order = 1;\n', [second]: 'export const Order = 1;\n' },
    {},
  );
  assert.equal(code, 1);
  assert.match(output, /demo\.service\.ts unique-export-name:Order = 1; another file/);
  assert.match(output, /other\.service\.ts unique-export-name:Order = 1/);
});

test('allows a re-export, a migrate entry point and a test to repeat a name', () => {
  const { code, output } = run(
    {
      'packages/core/src/demo/service/demo.service.ts': 'export const order = 1;\n',
      'packages/core/src/demo/index.ts': "export { order } from './service/demo.service.js';\n",
      'packages/core/src/demo/migrate.ts': 'export const migrate = 1;\n',
      'packages/core/src/other/migrate.ts': 'export const migrate = 1;\n',
      'packages/core/src/demo/__tests__/demo.unit.test.ts': 'export const order = 1;\n',
    },
    {},
  );
  assert.equal(code, 0, output);
});

test('refuses a comment that switches a cap or a functional rule off', () => {
  for (const comment of [
    '/* eslint-disable max-lines */',
    `/* oxlint-${'disable'} */`,
    '// oxlint-disable-next-line eslint/max-params -- generated by hand',
    '// oxlint-disable-next-line oss-functional/no-let',
    '/* oxlint-disable oss-functional/no-array-mutation */',
  ]) {
    const { code, output } = run({ [SERVICE]: `${comment}\n${serviceSource(1)}` }, {});
    assert.equal(code, 1, comment);
    assert.match(output, /new offender .*demo\.service\.ts no-ratchet-disable = 1/);
  }
  const hidden = "const glob = 'apps/*';\n// oxlint-disable-next-line max-lines\n";
  assert.equal(run({ [SERVICE]: hidden + serviceSource(1) }, {}).code, 1);
  const quoted = "const text = '// oxlint-disable-next-line max-lines';\n";
  assert.equal(run({ [SERVICE]: quoted + serviceSource(1) }, {}).code, 0);
  const other = '// oxlint-disable-next-line no-console -- max-lines is not switched off here\n';
  assert.equal(run({ [SERVICE]: other + serviceSource(1) }, {}).code, 0);
});

test('--moved does not carry the record of an index.ts to another index.ts', () => {
  const from = 'packages/core/src/demo/router/index.ts';
  const to = 'packages/core/src/other/router/index.ts';
  const { code, output, written } = run(
    { [to]: 'export const other = 1;\n' },
    { [from]: { 'index-is-barrel': 1 } },
    '--moved',
  );
  assert.equal(code, 1);
  assert.match(output, /new offender .*other\/router\/index\.ts index-is-barrel = 1/);
  assert.deepEqual(written, { [from]: { 'index-is-barrel': 1 } });
});
