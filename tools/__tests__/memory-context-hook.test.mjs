import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

const { hooks } = JSON.parse(
  readFileSync(
    new URL('../templates/consumer/__dot__rulesync/hooks.json', import.meta.url),
    'utf8',
  ),
);
const EVENTS = ['sessionStart', 'subagentStart', 'preToolUse'];
const memoryHooks = EVENTS.map((event) => ({
  event,
  entries: hooks[event].filter(({ command }) => command.includes('memory-context.mjs')),
}));

const directory = (prefix) => {
  const path = mkdtempSync(join(tmpdir(), prefix));
  after(() => rmSync(path, { recursive: true, force: true }));
  return path;
};
const repository = (script) => {
  const root = directory('memory context-');
  execFileSync('git', ['init', '-q'], { cwd: root });
  mkdirSync(join(root, 'nested'));
  if (script) {
    mkdirSync(join(root, '.rulesync/hooks'), { recursive: true });
    writeFileSync(join(root, '.rulesync/hooks/memory-context.mjs'), script);
  }
  return root;
};
const run = (command, cwd, input = '{}') => {
  const { status, stdout, stderr } = spawnSync('sh', ['-c', command], {
    cwd,
    input,
    encoding: 'utf8',
  });
  return { status, stdout, stderr };
};

for (const { event, entries } of memoryHooks) {
  test(`${event} runs the memory hook once`, () => {
    assert.equal(entries.length, 1);
  });

  const [{ command }] = entries;

  test(`${event} is silent without the memory hook, in and outside a repository`, () => {
    const silent = { status: 0, stdout: '', stderr: '' };
    assert.deepEqual(run(command, repository()), silent);
    assert.deepEqual(run(command, directory('no-repository-')), silent);
  });

  test(`${event} passes the payload through from a nested directory`, () => {
    const root = repository('process.stdin.pipe(process.stdout);');
    const payload = JSON.stringify({ hook_event_name: event });
    assert.deepEqual(run(command, join(root, 'nested'), payload), {
      status: 0,
      stdout: payload,
      stderr: '',
    });
  });

  test(`${event} reports a failing memory hook without the exit code that denies`, () => {
    const root = repository("console.error('broken'); process.exit(2);");
    assert.deepEqual(run(command, root), { status: 1, stdout: '', stderr: 'broken\n' });
  });
}

test('the preToolUse memory hook matches shell calls and file edits only', () => {
  const { matcher } = memoryHooks.find(({ event }) => event === 'preToolUse').entries[0];
  const matches = (tool) => new RegExp(`^(?:${matcher})$`).test(tool);
  assert.deepEqual(['Bash', 'apply_patch', 'spawn_agent'].map(matches), [true, true, false]);
});
