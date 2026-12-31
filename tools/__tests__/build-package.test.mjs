import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const SCRIPT = join(import.meta.dirname, '../build/build-package.mjs');

function buildFixture(t, files) {
  const cwd = mkdtempSync(join(tmpdir(), 'build-package-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, 'src/__tests__'), { recursive: true });
  writeFileSync(
    join(cwd, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        rootDir: './src',
        outDir: './dist',
        module: 'nodenext',
        strict: true,
        types: [],
      },
      include: ['src/**/*'],
      exclude: ['src/**/__tests__/**'],
    }),
  );
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(cwd, name), content);
  }
  const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT], {
    cwd,
    encoding: 'utf8',
  });
  return { status, output: stdout + stderr, dist: (name) => join(cwd, 'dist', name) };
}

test('emits one module with declarations and a source map per source, without excluded files', (t) => {
  const { status, output, dist } = buildFixture(t, {
    'src/a.ts': 'export const a: number = 1;\n',
    'src/b.ts': "export { a } from './a.js';\n",
    'src/__tests__/a.test.ts': 'export const skipped = true;\n',
  });
  assert.equal(status, 0, output);
  for (const name of ['a', 'b']) {
    assert.ok(existsSync(dist(`${name}.d.ts`)));
    assert.ok(existsSync(dist(`${name}.js.map`)));
  }
  assert.match(readFileSync(dist('b.js'), 'utf8'), /from "\.\/a\.js"/);
  assert.match(readFileSync(dist('a.js'), 'utf8'), /sourceMappingURL=a\.js\.map/);
  assert.ok(!existsSync(dist('__tests__')));
});

test('fails on a type error and writes nothing', (t) => {
  const { status, output, dist } = buildFixture(t, {
    'src/a.ts': "export const a: number = 'one';\n",
  });
  assert.equal(status, 1);
  assert.match(output, /not assignable/);
  assert.ok(!existsSync(dist('')));
});
