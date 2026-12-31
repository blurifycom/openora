import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const BUN = resolve('node_modules/.bin/bun');
const SHARED_CONFIG = resolve('packages/core/oxlint/oxlintrc.json');

const lintedRules = (filename, source) => {
  const dir = mkdtempSync(join(tmpdir(), 'oxlint-test-quality-'));
  try {
    writeFileSync(join(dir, '.oxlintrc.json'), JSON.stringify({ extends: [SHARED_CONFIG] }));
    mkdirSync(dirname(join(dir, filename)), { recursive: true });
    writeFileSync(join(dir, filename), source);
    let output;
    try {
      output = execFileSync(BUN, ['lint', '--format', 'json', filename], {
        cwd: dir,
        encoding: 'utf8',
      });
    } catch (error) {
      output = error.stdout;
    }
    return JSON.parse(output)
      .diagnostics.map((diagnostic) => diagnostic.code)
      .filter((code) => code.includes('openora-tests'))
      .sort();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test('flags waitForTimeout in a spec', () => {
  assert.deepEqual(lintedRules('wait.spec.ts', 'await page.waitForTimeout(500);\n'), [
    'openora-tests(no-wait-for-timeout)',
  ]);
});

test('flags a screenshot written to a path', () => {
  assert.deepEqual(lintedRules('shot.spec.ts', "await page.screenshot({ path: 'a.png' });\n"), [
    'openora-tests(no-unasserted-screenshot)',
  ]);
});

test('allows an asserted screenshot', () => {
  assert.deepEqual(
    lintedRules('shot.spec.ts', "await expect(page).toHaveScreenshot('a.png');\n"),
    [],
  );
});

test('flags locator.focus() in a spec', () => {
  assert.deepEqual(lintedRules('keys.spec.ts', 'await button.focus();\n'), [
    'openora-tests(no-focus-for-keyboard)',
  ]);
});

test('flags waitForTimeout in a nested spec', () => {
  assert.deepEqual(lintedRules('tests/web/wait.spec.ts', 'await page.waitForTimeout(500);\n'), [
    'openora-tests(no-wait-for-timeout)',
  ]);
});

test('flags locator.focus() in a nested spec', () => {
  assert.deepEqual(lintedRules('tests/web/keys.spec.ts', 'await button.focus();\n'), [
    'openora-tests(no-focus-for-keyboard)',
  ]);
});

test('allows focus() in a unit test', () => {
  assert.deepEqual(lintedRules('keys.test.ts', 'input.focus();\n'), []);
});

test('flags a nullish fallback inside expect', () => {
  assert.deepEqual(lintedRules('box.spec.ts', 'expect(box?.y ?? 0).toBe(10);\n'), [
    'openora-tests(no-fallback-in-expect)',
  ]);
});

test('flags an or fallback inside expect.soft', () => {
  assert.deepEqual(lintedRules('id.test.ts', "expect.soft(id || '').toBe('a');\n"), [
    'openora-tests(no-fallback-in-expect)',
  ]);
});

test('allows an or between two conditions inside expect', () => {
  assert.deepEqual(
    lintedRules('level.test.ts', "expect(level === 'read' || level === 'write').toBe(true);\n"),
    [],
  );
});

test('allows a fallback outside expect', () => {
  assert.deepEqual(
    lintedRules('id.test.ts', "const id = row ?? 'a';\nexpect(id).toBe('a');\n"),
    [],
  );
});

test('leaves non-test files alone', () => {
  assert.deepEqual(lintedRules('page.ts', 'await page.waitForTimeout(500);\n'), []);
});
