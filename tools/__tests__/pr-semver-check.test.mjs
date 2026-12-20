import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classify } from '../pr/classify.mjs';
import { checkSemver } from '../pr/semver-check.mjs';

const script = join(dirname(fileURLToPath(import.meta.url)), '../pr/semver-check.mjs');
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../..');
const CORE = 'packages/core/src';
const MIGRATION = `${CORE}/wallet/drizzle/migrations/0070_accounts.sql`;
const BREAKING_BODY =
  '## Breaking change\n\nThe ./legacy export is gone. Consumers import ./next.\n';

const file = (filename, extra = {}) => ({ filename, status: 'modified', ...extra });
const dropColumn = file(MIGRATION, {
  status: 'added',
  patch: '@@ -0,0 +1 @@\n+ALTER TABLE "wallet"."accounts" DROP COLUMN "legacy";',
});
const additiveMigration = file(MIGRATION, {
  status: 'added',
  patch: '@@ -0,0 +1 @@\n+CREATE TABLE "wallet"."notes" ("id" text);',
});
const docs = file('docs/standards/pr-description.md');

const check = (files, labels = [], body = '') => checkSemver(classify(files), { labels, body });

test('a docs-only change with semver:patch passes', () => {
  const outcome = check([docs], ['semver:patch']);
  assert.equal(outcome.required, 'patch');
  assert.deepEqual(outcome.problems, []);
});

test('a missing semver label fails and names the level the files require', () => {
  const outcome = check([additiveMigration], []);
  assert.equal(outcome.required, 'minor');
  assert.equal(outcome.problems.length, 1);
  assert.match(outcome.problems[0], /add one label of semver:patch, semver:minor, semver:major/);
  assert.match(outcome.problems[0], /requires semver:minor: migration in `packages\/core/);
});

test('two semver labels fail', () => {
  const outcome = check([docs], ['semver:patch', 'semver:minor']);
  assert.deepEqual(outcome.problems, ['keep one semver label, found semver:patch, semver:minor.']);
});

test('a minor label on a change that drops a column fails as below major', () => {
  const outcome = check([dropColumn], ['semver:minor']);
  assert.equal(outcome.required, 'major');
  assert.equal(outcome.problems.length, 1);
  assert.match(
    outcome.problems[0],
    /^semver:minor is below the required semver:major, set by drop in/,
  );
});

test('semver:major without a Breaking change section fails', () => {
  const outcome = check([dropColumn], ['semver:major'], '## Goal\n\nDrop a column.\n');
  assert.deepEqual(outcome.problems.length, 1);
  assert.match(outcome.problems[0], /non-empty "## Breaking change" section/);
});

test('semver:major with a Breaking change section passes', () => {
  const outcome = check([dropColumn], ['semver:major'], BREAKING_BODY);
  assert.deepEqual(outcome.problems, []);
});

test('an empty Breaking change section does not count', () => {
  const outcome = check([dropColumn], ['semver:major'], '## Breaking change\n\n<!-- todo -->\n');
  assert.equal(outcome.problems.length, 1);
});

test('the breaking label from the author requires major', () => {
  const outcome = check([docs], ['breaking', 'semver:patch']);
  assert.equal(outcome.required, 'major');
  assert.match(
    outcome.problems[0],
    /semver:patch is below the required semver:major, set by breaking label/,
  );
});

test('a change whose file list could not be read fails closed', () => {
  const outcome = checkSemver(classify([], {}), { labels: ['semver:patch'] });
  assert.equal(outcome.required, null);
  assert.match(outcome.problems[0], /cannot compute the required semver: no changed files/);
});

test('the CLI exits 1 with the problems and 0 when the label matches', () => {
  const dir = mkdtempSync(join(tmpdir(), 'semver-check-'));
  try {
    const classifyPath = join(dir, 'classify.json');
    const bodyPath = join(dir, 'body.md');
    const labelsPath = join(dir, 'labels.json');
    writeFileSync(classifyPath, JSON.stringify(classify([additiveMigration])));
    writeFileSync(bodyPath, '## Goal\n');
    writeFileSync(labelsPath, JSON.stringify([{ name: 'risk:money' }]));
    const failed = spawnSync(
      process.execPath,
      [script, '--classify', classifyPath, '--body', bodyPath, '--labels', labelsPath],
      { encoding: 'utf8' },
    );
    assert.equal(failed.status, 1, failed.stderr);
    assert.match(failed.stdout, /add one label of/);
    writeFileSync(labelsPath, JSON.stringify(['semver:minor']));
    const passed = spawnSync(
      process.execPath,
      [script, '--classify', classifyPath, '--body', bodyPath, '--labels', labelsPath],
      { encoding: 'utf8' },
    );
    assert.equal(passed.status, 0, passed.stdout);
    const usage = spawnSync(process.execPath, [script, '--classify', classifyPath], {
      encoding: 'utf8',
    });
    assert.equal(usage.status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the triage workflow runs the semver check as a blocking step', () => {
  const workflow = readFileSync(join(repoRoot, '.github/workflows/pr-triage.yml'), 'utf8');
  assert.match(workflow, /node tools\/pr\/semver-check\.mjs --classify/);
  assert.match(
    workflow,
    /name: Enforce semver label\n\s+run: exit "\$\(cat "\$TRIAGE_DIR\/semver\.status"\)"/,
  );
});
