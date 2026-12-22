import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const repoRoot = resolve(import.meta.dirname, '../..');
const config = {
  jsPlugins: [join(repoRoot, 'tools/lint/oxlint-module-shape-plugin.mjs')],
  rules: { 'oss-module-shape/no-adapter-call-in-tx': 'error' },
};

const SERVICE = 'packages/core/src/demo/service/demo.service.ts';
const SUBMIT = 'packages/core/src/demo/service/orders/submit-order.ts';
const RESUBMIT = 'packages/core/src/demo/service/refunds/submit-order.ts';
const methodRecord = {
  'no-adapter-call-in-tx': [`${SERVICE}:DemoService.submitOrder:this.payAdapter.submit`],
};
const emptied = 'export class DemoService {}\n';
const useCase = `export const submitOrder = (deps) =>
  deps.db.transaction(async () => {
    await deps.payAdapter.submit();
  });
`;

function run(files, baseline, ...flags) {
  const root = mkdtempSync(join(tmpdir(), 'lint-baseline-'));
  const baselinePath = join(root, 'baseline.json');
  writeFileSync(join(root, '.oxlintrc.json'), JSON.stringify(config));
  writeFileSync(baselinePath, JSON.stringify(baseline));
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  }
  const result = spawnSync(
    join(repoRoot, 'node_modules/.bin/tsx'),
    [join(repoRoot, 'tools/lint/lint-baseline.ts'), '--root', root, ...flags],
    { encoding: 'utf8', env: { ...process.env, OPENORA_LINT_BASELINE_FILE: baselinePath } },
  );
  const written = JSON.parse(readFileSync(baselinePath, 'utf8'));
  rmSync(root, { recursive: true, force: true });
  return { code: result.status, output: result.stdout + result.stderr, written };
}

test('--moved carries a method record to the use case that replaced it', () => {
  const { code, output, written } = run(
    { [SERVICE]: emptied, [SUBMIT]: useCase },
    methodRecord,
    '--moved',
  );
  assert.equal(code, 0, output);
  assert.deepEqual(written, {
    'no-adapter-call-in-tx': [`${SUBMIT}:submitOrder:deps.payAdapter.submit`],
  });
});

test('--moved with a manifest follows a method to its new name', () => {
  const dir = mkdtempSync(join(tmpdir(), 'moved-manifest-'));
  const manifest = join(dir, 'demo.json');
  const plan = { file: 'demo.service.ts', class: 'DemoService', deps: 'DemoDeps' };
  writeFileSync(
    manifest,
    JSON.stringify({ classes: [{ ...plan, rename: { submitOrder: 'placeOrder' } }] }),
  );
  const files = {
    [SERVICE]: emptied,
    [SUBMIT]: useCase.replace('const submitOrder', 'const placeOrder'),
  };
  const unnamed = run(files, methodRecord, '--moved');
  const named = run(files, methodRecord, '--moved', manifest);
  rmSync(dir, { recursive: true, force: true });
  assert.equal(unnamed.code, 1, unnamed.output);
  assert.equal(named.code, 0, named.output);
  assert.deepEqual(named.written, {
    'no-adapter-call-in-tx': [`${SUBMIT}:placeOrder:deps.payAdapter.submit`],
  });
});

test('--moved follows a method to the function that replaced it in the same file', () => {
  const { code, output, written } = run({ [SERVICE]: useCase }, methodRecord, '--moved');
  assert.equal(code, 0, output);
  assert.deepEqual(written, {
    'no-adapter-call-in-tx': [`${SERVICE}:submitOrder:deps.payAdapter.submit`],
  });
});

test('--moved refuses a use case that gained a second violation', () => {
  const grown = useCase.replace(
    'await deps.payAdapter.submit();',
    'await deps.payAdapter.submit();\n    await deps.payAdapter.cancel();',
  );
  const { code, output } = run({ [SERVICE]: emptied, [SUBMIT]: grown }, methodRecord, '--moved');
  assert.equal(code, 1);
  assert.match(output, /new offender no-adapter-call-in-tx .*submitOrder:deps\.payAdapter\.cancel/);
});

test('--moved lists two candidates instead of choosing one', () => {
  const { code, output, written } = run(
    { [SERVICE]: emptied, [SUBMIT]: useCase, [RESUBMIT]: useCase },
    methodRecord,
    '--moved',
  );
  assert.equal(code, 1);
  assert.match(output, /ambiguous move .*orders\/submit-order\.ts.*refunds\/submit-order\.ts/);
  assert.deepEqual(written, methodRecord);
});

test('--update drops fixed records and refuses new ones', () => {
  const dropped = run({ [SERVICE]: emptied }, methodRecord, '--update');
  assert.equal(dropped.code, 0, dropped.output);
  assert.deepEqual(dropped.written, { 'no-adapter-call-in-tx': [] });
  const refused = run({ [SUBMIT]: useCase }, {}, '--update');
  assert.equal(refused.code, 1);
  assert.deepEqual(refused.written, {});
});
