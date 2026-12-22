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
