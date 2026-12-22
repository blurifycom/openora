import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const repoRoot = resolve(import.meta.dirname, '../..');

function run(paths, baseline) {
  const root = mkdtempSync(join(tmpdir(), 'module-shape-'));
  for (const path of paths) {
    const file = join(root, 'packages/core/src', path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, 'export {};\n');
  }
  if (baseline) {
    mkdirSync(join(root, 'tools/lint'), { recursive: true });
    writeFileSync(join(root, 'tools/lint/shape-baseline.json'), JSON.stringify(baseline));
  }
  const result = spawnSync(
    join(repoRoot, 'node_modules/.bin/tsx'),
    [join(repoRoot, 'tools/lint/verify-module-shape.ts'), '--root', root],
    { encoding: 'utf8' },
  );
  rmSync(root, { recursive: true, force: true });
  return { code: result.status, output: result.stdout + result.stderr };
}

test('accepts one group level in a layer', () => {
  const { code, output } = run([
    'wallet/service/withdrawal/approve-withdrawal.ts',
    'wallet/service/withdrawal/__tests__/approve-withdrawal.int.test.ts',
    'pam/identity/router/session.router.ts',
  ]);
  assert.equal(code, 0, output);
});

test('refuses a second group level and names the folder', () => {
  const { code, output } = run(['wallet/service/withdrawal/steps/lock-account.ts']);
  assert.equal(code, 1);
  assert.match(output, /wallet\/service\/withdrawal\/steps: a second group level/);
});

const serviceFiles = (count) =>
  Array.from({ length: count }, (_, index) => `wallet/service/part-${index}.service.ts`);

test('accepts 12 files directly in a layer folder and does not count its tests', () => {
  const { code, output } = run([
    ...serviceFiles(12),
    'wallet/service/__tests__/part.unit.test.ts',
    'wallet/service/withdrawal/approve-withdrawal.ts',
  ]);
  assert.equal(code, 0, output);
});

test('refuses the 13th file in a layer folder unless the baseline records it', () => {
  const { code, output } = run(serviceFiles(13));
  assert.equal(code, 1);
  assert.match(
    output,
    /wallet\/service files-in-layer = 13; .*move related ones to <layer>\/<group>/,
  );
  const recorded = { 'packages/core/src/wallet/service': { 'files-in-layer': 13 } };
  assert.equal(run(serviceFiles(13), recorded).code, 0);
});

test('refuses a router or contract group that service/ does not have', () => {
  const service = 'wallet/service/withdrawal/approve-withdrawal.ts';
  const { code, output } = run([
    service,
    'wallet/router/deposit.router.ts',
    'wallet/contract/deposit.ts',
  ]);
  assert.equal(code, 1);
  assert.match(output, /router\/deposit\.router\.ts group-in-service/);
  assert.match(output, /contract\/deposit\.ts group-in-service/);
});

test('accepts matching groups, and any names while service/ is flat', () => {
  const grouped = run([
    'wallet/service/withdrawal/approve-withdrawal.ts',
    'wallet/service/shared/lock-account.ts',
    'wallet/router/withdrawal.router.ts',
    'wallet/router/index.ts',
    'wallet/router/internal-money.router.ts',
    'wallet/contract/withdrawal.ts',
    'wallet/contract/shared.ts',
    'wallet/contract/agent-tools.ts',
  ]);
  assert.equal(grouped.code, 0, grouped.output);
  const flat = run(['wallet/service/wallet.service.ts', 'wallet/router/deposit.router.ts']);
  assert.equal(flat.code, 0, flat.output);
});

test('accepts a flat file named after the module next to a service group', () => {
  const { code, output } = run([
    'pam/player-note/service/review/approve-note.ts',
    'pam/player-note/router/player-note.router.ts',
    'pam/player-note/contract/player-note.ts',
  ]);
  assert.equal(code, 0, output);
});
