import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
