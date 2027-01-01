import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
mkdirSync(join(repoRoot, '.cache'), { recursive: true });
const sandbox = mkdtempSync(join(repoRoot, '.cache', 'create-service-'));
after(() => rmSync(sandbox, { recursive: true, force: true }));

copyFileSync(join(repoRoot, 'extensions.config.ts'), join(sandbox, 'extensions.config.ts'));
copyFileSync(join(repoRoot, 'package.json'), join(sandbox, 'package.json'));
const rootConfig = readFileSync(join(sandbox, 'extensions.config.ts'), 'utf8');

const bin = (name) => join(repoRoot, 'node_modules', '.bin', name);
const createService = (name) =>
  spawnSync(bin('tsx'), [join(repoRoot, 'tools', 'create', 'create-service.ts'), name], {
    cwd: sandbox,
    encoding: 'utf8',
  });
const typecheck = (name) =>
  spawnSync(bin('bun'), ['check', '-p', join(sandbox, 'apps', name, 'tsconfig.json')], {
    cwd: sandbox,
    encoding: 'utf8',
  });

test('a generated service is declared in the root services and its host compiles', () => {
  const created = createService('payments');
  assert.equal(created.status, 0, created.stderr);
  assert.match(
    readFileSync(join(sandbox, 'extensions.config.ts'), 'utf8'),
    /services: \['api', 'payments'\]/,
  );
  const checked = typecheck('payments');
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);
});

test('a host selecting a service the root does not declare fails to compile', () => {
  const created = createService('ledger');
  assert.equal(created.status, 0, created.stderr);
  writeFileSync(join(sandbox, 'extensions.config.ts'), rootConfig);
  const checked = typecheck('ledger');
  assert.notEqual(checked.status, 0);
  const output = checked.stdout + checked.stderr;
  assert.match(output, /TS2345/);
  assert.match(output, /Argument of type '"ledger"'/);
});

test('a service already declared is refused', () => {
  const created = createService('api');
  assert.equal(created.status, 1);
  assert.match(created.stderr, /already declares the "api" service/);
});
