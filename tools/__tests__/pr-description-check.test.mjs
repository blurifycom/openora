import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDescription } from '../pr/description-check.mjs';

const script = join(dirname(fileURLToPath(import.meta.url)), '../pr/description-check.mjs');
const ALWAYS = ['## Goal', '## Decisions', '## Why', '## What was tested', '## Consumer impact'];

const result = (overrides = {}) => ({
  version: 1,
  labels: ['risk:money', 'migration'],
  risk: [{ label: 'risk:money', rule: 'money-wallet', files: ['x'] }],
  sections: [
    { id: 'risk', heading: '## Risk', files: ['x'] },
    { id: 'migration', heading: '## Migration', files: ['y.sql'] },
  ],
  always: ALWAYS,
  migrations: [],
  untriaged: [],
  ...overrides,
});

const filled = (headingsList) =>
  headingsList.map((heading) => `${heading}\n\n- Real content for ${heading}.\n`).join('\n');

const problems = (body, classifyResult = result(), labels) =>
  checkDescription(body, classifyResult, labels).map(
    ({ heading, problem }) => `${problem} ${heading}`,
  );

test('a body with every required section filled passes', () => {
  assert.deepEqual(problems(filled([...ALWAYS, '## Risk', '## Migration'])), []);
});

test('sections holding only HTML comments are empty', () => {
  const body =
    filled([...ALWAYS, '## Risk']) + '\n## Migration\n\n<!-- lock level\nrollback plan -->\n';
  assert.deepEqual(problems(body), ['empty ## Migration']);
});

test('a template of comments only fails every required section', () => {
  const body =
    '<!-- fill in -->\n' +
    [...ALWAYS, '## Risk', '## Migration'].map((h) => `${h}\n<!-- x -->`).join('\n');
  assert.equal(problems(body).length, 7);
});

test('placeholders and empty bullets count as empty', () => {
  const body =
    filled(['## Goal', '## Decisions', '## Why', '## Risk']) +
    '\n## What was tested\n\n- N/A\n\n## Consumer impact\n\n- \n-\n**TBD**\n\n## Migration\n\n- [ ] \n---\n';
  assert.deepEqual(problems(body), [
    'empty ## What was tested',
    'empty ## Consumer impact',
    'empty ## Migration',
  ]);
});

test('a missing triggered section is reported', () => {
  assert.deepEqual(problems(filled([...ALWAYS, '## Risk'])), ['missing ## Migration']);
});

test('extra sections pass', () => {
  assert.deepEqual(
    problems(filled([...ALWAYS, '## Risk', '## Migration', '## Data model', '## Notes'])),
    [],
  );
});

test('a heading inside a code fence does not count as the section', () => {
  const body = filled([...ALWAYS, '## Risk']) + '\n```md\n## Migration\n- x\n```\n';
  assert.deepEqual(problems(body), ['missing ## Migration']);
});

test('risk:low docs only needs only Goal', () => {
  const docsOnly = result({
    labels: ['risk:low'],
    risk: [{ label: 'risk:low', rule: 'docs-only', files: ['docs/a.md'] }],
    sections: [],
  });
  assert.deepEqual(problems('## Goal\n\nExplain the retry policy.\n', docsOnly), []);
  assert.deepEqual(problems('## Goal\n\n<!-- -->\n', docsOnly), ['empty ## Goal']);
  const testsOnly = result({
    labels: ['risk:low'],
    risk: [{ label: 'risk:low', rule: 'tests-only', files: ['a.test.ts'] }],
    sections: [],
  });
  assert.equal(problems('## Goal\n\nCover the retry.\n', testsOnly).length, 4);
});

test('a hand-added label requires its section', () => {
  const base = result({ labels: ['untriaged'], risk: [], sections: [] });
  assert.deepEqual(problems(filled(ALWAYS), base, ['perf']), ['missing ## Performance']);
  assert.deepEqual(problems(filled(ALWAYS), base, ['risk:auth']), ['missing ## Risk']);
});

test('CLI exits 1 with a hint and the doc link, 0 when complete, 2 on bad input', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pr-description-'));
  try {
    writeFileSync(join(dir, 'classify.json'), JSON.stringify(result()));
    writeFileSync(join(dir, 'labels.json'), JSON.stringify([{ name: 'risk:money' }]));
    writeFileSync(join(dir, 'short.md'), filled(ALWAYS));
    writeFileSync(join(dir, 'full.md'), filled([...ALWAYS, '## Risk', '## Migration']));
    const runCheck = (body, extra = []) =>
      spawnSync(
        process.execPath,
        [script, '--classify', join(dir, 'classify.json'), '--body', join(dir, body), ...extra],
        { encoding: 'utf8' },
      );
    const short = runCheck('short.md', ['--labels', join(dir, 'labels.json')]);
    assert.equal(short.status, 1);
    assert.match(short.stdout, /docs\/standards\/pr-description\.md/);
    assert.match(short.stdout, /- missing ## Migration: Lock level/);
    assert.equal(runCheck('full.md').status, 0);
    assert.equal(runCheck('absent.md').status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI --required checks only the named headings and needs no classify file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pr-description-'));
  try {
    const template = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), '../../.github/pull_request_template.md'),
      'utf8',
    );
    writeFileSync(join(dir, 'template.md'), template);
    writeFileSync(join(dir, 'empty.md'), '');
    writeFileSync(join(dir, 'goal.md'), '## Goal\n\nCoerce the limit query to a number.\n');
    const runRequired = (body, required = '## Goal') =>
      spawnSync(process.execPath, [script, '--required', required, '--body', join(dir, body)], {
        encoding: 'utf8',
      });
    const untouched = runRequired('template.md');
    assert.equal(untouched.status, 1);
    assert.match(untouched.stdout, /- empty ## Goal: One or two sentences/);
    assert.match(runRequired('empty.md').stdout, /- missing ## Goal/);
    assert.equal(runRequired('goal.md').status, 0);
    assert.equal(runRequired('goal.md', '## Goal,## Why').status, 1);
    assert.equal(runRequired('goal.md', 'Goal').status, 2);
    const mixed = spawnSync(
      process.execPath,
      [
        script,
        '--required',
        '## Goal',
        '--classify',
        join(dir, 'goal.md'),
        '--body',
        join(dir, 'goal.md'),
      ],
      { encoding: 'utf8' },
    );
    assert.equal(mixed.status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('lines starting with N/A, TBD or TODO and lone details tags are placeholders', () => {
  const body =
    filled(['## Goal', '## Decisions', '## Risk', '## Migration']) +
    '\n## Why\n\nN/A.\n\n## What was tested\n\n- TODO\nTBD: later\n' +
    '\n## Consumer impact\n\n<details>\n<summary>\n</summary>\nN/A: no env change\n</details>\n';
  assert.deepEqual(problems(body), [
    'empty ## Why',
    'empty ## What was tested',
    'empty ## Consumer impact',
  ]);
});

test('words that only start like a placeholder still count as content', () => {
  const body =
    filled(['## Goal', '## Decisions', '## Why', '## What was tested', '## Risk', '## Migration']) +
    '\n## Consumer impact\n\nNational limits route is unchanged.\n';
  assert.deepEqual(problems(body), []);
});

test('the PR template and the standard both allow a section added by hand', () => {
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../..');
  const rule = 'You may also add one by hand when it helps the reviewer.';
  for (const path of ['.github/pull_request_template.md', 'docs/standards/pr-description.md']) {
    assert.ok(readFileSync(join(repoRoot, path), 'utf8').includes(rule), path);
  }
});
