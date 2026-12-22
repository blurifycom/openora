import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../..');

const turboTasks = (command) => {
  const match = /turbo run ((?:[\w:-]+\s+)+)/.exec(command.replaceAll(/\s+/g, ' ') + ' ');
  assert.ok(match, `no turbo run task list in: ${command}`);
  return match[1]
    .trim()
    .split(' ')
    .filter((task) => !task.startsWith('-'));
};

function verifyScriptTasks() {
  const { scripts } = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
  return turboTasks(scripts.verify);
}

function ciVerifyStepTasks() {
  const workflow = readFileSync(join(repoRoot, '.github/workflows/ci.yml'), 'utf8');
  const step = /- name: Verify\n\s+run: >-\n((?:\s{10,}.*\n)+)/.exec(workflow);
  assert.ok(step, 'no Verify step in .github/workflows/ci.yml');
  return turboTasks(step[1]);
}

const outsideCiVerifyStep = ['test:integration', 'test:scaffold'];

test('the CI Verify step runs the verify script tasks minus the ones it cannot list', () => {
  const expected = verifyScriptTasks().filter((task) => !outsideCiVerifyStep.includes(task));
  assert.deepEqual([...ciVerifyStepTasks()].sort(), [...expected].sort());
});

test('both the verify script and the CI Verify step end with check:drift', () => {
  const { scripts } = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
  const workflow = readFileSync(join(repoRoot, '.github/workflows/ci.yml'), 'utf8');
  assert.match(scripts.verify, /&& pnpm check:drift/);
  assert.match(workflow, /&&\s+pnpm check:drift/);
});
