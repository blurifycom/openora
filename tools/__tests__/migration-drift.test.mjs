import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), '../verify/migration-drift.ts');
const DRIZZLE = 'packages/core/src/demo/drizzle';
const JOURNAL = `${DRIZZLE}/meta/_journal.json`;
const NEW_MIGRATION = `${DRIZZLE}/0001_new.sql`;

function workspace(generator) {
  const root = mkdtempSync(join(tmpdir(), 'migration-drift-'));
  const files = {
    'package.json': JSON.stringify({ name: 'root', private: true }),
    'pnpm-workspace.yaml': 'packages:\n - packages/*\n',
    'packages/core/package.json': JSON.stringify({
      name: '@openora/core',
      private: true,
      scripts: { 'gen:drizzle': 'node generate.mjs' },
    }),
    'packages/core/generate.mjs': generator,
    [JOURNAL]: '{"entries":[]}\n',
  };
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  }
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['add', '-A'], { cwd: root });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base'], {
    cwd: root,
  });
  return root;
}

function check(root) {
  const result = spawnSync('pnpm', ['exec', 'tsx', script, '--root', root], { encoding: 'utf8' });
  return { code: result.status, output: result.stdout + result.stderr };
}

const DRIFTING = `import { writeFileSync } from 'node:fs';
writeFileSync('src/demo/drizzle/0001_new.sql', 'CREATE TABLE t ();\\n');
writeFileSync('src/demo/drizzle/meta/_journal.json', '{"entries":[1]}\\n');
`;

test('a schema change with no committed migration fails and leaves the tree as it was', () => {
  const root = workspace(DRIFTING);
  try {
    const { code, output } = check(root);
    assert.equal(code, 1);
    assert.match(output, /0001_new\.sql/);
    assert.match(output, /has no committed migration/);
    assert.equal(existsSync(join(root, NEW_MIGRATION)), false);
    assert.equal(readFileSync(join(root, JOURNAL), 'utf8'), '{"entries":[]}\n');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an uncommitted migration already in the tree still fails and is kept', () => {
  const root = workspace(DRIFTING);
  try {
    writeFileSync(join(root, NEW_MIGRATION), 'CREATE TABLE t ();\n');
    const { code } = check(root);
    assert.equal(code, 1);
    assert.equal(readFileSync(join(root, NEW_MIGRATION), 'utf8'), 'CREATE TABLE t ();\n');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('schemas that match their migrations pass', () => {
  const root = workspace('');
  try {
    const { code, output } = check(root);
    assert.equal(code, 0, output);
    assert.match(output, /ok: migrations match/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
