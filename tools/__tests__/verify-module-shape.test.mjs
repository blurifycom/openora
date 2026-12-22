import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const repoRoot = resolve(import.meta.dirname, '../..');

function run(paths) {
  const root = mkdtempSync(join(tmpdir(), 'module-shape-'));
  for (const path of paths) {
    const file = join(root, 'packages/core/src', path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, 'export {};\n');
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
