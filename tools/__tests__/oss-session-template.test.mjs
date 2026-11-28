import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const template = fileURLToPath(
  new URL('../templates/consumer/tools/oss-session.mjs.tpl', import.meta.url),
);
const sandbox = realpathSync(mkdtempSync(join(tmpdir(), 'oss-session-')));
const consumer = join(sandbox, 'consumer');
const oss = join(sandbox, 'oss');
const bin = join(sandbox, 'bin');
const calls = join(sandbox, 'calls.jsonl');
const script = join(consumer, 'tools', 'oss-session.mjs');
const branch = 'feat/paired-change';
const worktree = join(oss, '.worktrees', 'feat+paired-change');

const git = (...args) => execFileSync('git', args, { cwd: oss, stdio: 'pipe' });
const stub = (name, body) => {
  writeFileSync(join(bin, name), `#!/usr/bin/env node\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
};
const record = `require('node:fs').appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ bin: require('node:path').basename(process.argv[1]), argv: process.argv.slice(2), cwd: process.cwd() }) + '\\n');`;

mkdirSync(join(consumer, 'tools'), { recursive: true });
mkdirSync(oss);
mkdirSync(bin);
writeFileSync(script, readFileSync(template, 'utf8').replaceAll('{{ossFromRoot}}', '../oss'));
git('init', '--quiet', '--initial-branch=dev');
git(
  '-c',
  'user.email=t@example.com',
  '-c',
  'user.name=t',
  'commit',
  '--quiet',
  '--allow-empty',
  '-m',
  'init',
);

stub(
  'pnpm',
  `${record}
const { execFileSync } = require('node:child_process');
const { existsSync } = require('node:fs');
if (process.env.FAKE_PNPM_FAIL) process.exit(1);
const target = ${JSON.stringify(oss)} + '/.worktrees/' + process.argv[3].replaceAll('/', '+');
if (!existsSync(target)) execFileSync('git', ['-C', ${JSON.stringify(oss)}, 'worktree', 'add', '--quiet', '-b', process.argv[3], target]);`,
);
stub(
  'claude',
  `${record}
process.stdout.write(process.env.FAKE_CLAUDE_OUT ?? JSON.stringify({ result: 'opened a draft PR', session_id: 'sess-1', is_error: false }));
process.exit(Number(process.env.FAKE_CLAUDE_EXIT ?? 0));`,
);
stub('osascript', record);

after(() => rmSync(sandbox, { recursive: true, force: true }));
beforeEach(() => {
  rmSync(calls, { force: true });
  if (existsSync(worktree)) {
    rmSync(join(gitDir(), 'oss-session.json'), { force: true });
  }
});

const gitDir = () =>
  execFileSync('git', ['-C', worktree, 'rev-parse', '--absolute-git-dir'], {
    encoding: 'utf8',
  }).trim();
const stateFile = () => join(gitDir(), 'oss-session.json');
const callsOf = (name) =>
  existsSync(calls)
    ? readFileSync(calls, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
        .filter((call) => call.bin === name)
    : [];
const session = (args, env = {}) =>
  spawnSync('node', [script, ...args], {
    cwd: consumer,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      TERM_PROGRAM: 'Apple_Terminal',
      ...env,
    },
  });
const valueAfter = (argv, flag) => argv[argv.indexOf(flag) + 1];

test('headless creates the worktree through oss:worktree, runs claude in it and stores the session id in its git dir', () => {
  const run = session([branch, 'add a currency filter']);
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(callsOf('pnpm')[0].argv, ['oss:worktree', branch]);
  const [claude] = callsOf('claude');
  assert.equal(claude.cwd, worktree);
  assert.equal(valueAfter(claude.argv, '--output-format'), 'json');
  assert.equal(valueAfter(claude.argv, '--permission-mode'), 'auto');
  assert.equal(valueAfter(claude.argv, '-n'), 'feat+paired-change-oss');
  assert.ok(!claude.argv.includes('--resume'));
  const prompt = valueAfter(claude.argv, '-p');
  assert.match(prompt, /paired OSS change/);
  assert.match(prompt, /no ticket id in any file/);
  assert.match(prompt, /draft PR/);
  assert.ok(prompt.endsWith('add a currency filter'));
  assert.equal(run.stdout, 'opened a draft PR\nsession: sess-1\n');
  assert.equal(JSON.parse(readFileSync(stateFile(), 'utf8')).sessionId, 'sess-1');
  assert.equal(
    execFileSync('git', ['-C', worktree, 'status', '--porcelain'], { encoding: 'utf8' }),
    '',
  );
});

test('a stored session is resumed, and --fresh starts a new one', () => {
  session([branch, 'first']);
  session([branch, 'second'], {
    FAKE_CLAUDE_OUT: JSON.stringify({ result: 'ok', session_id: 'sess-2' }),
  });
  assert.equal(valueAfter(callsOf('claude')[1].argv, '--resume'), 'sess-1');
  assert.equal(JSON.parse(readFileSync(stateFile(), 'utf8')).sessionId, 'sess-2');
  session([branch, 'third', '--fresh']);
  assert.ok(!callsOf('claude')[2].argv.includes('--resume'));
});

test('an is_error result or a failing claude exits non-zero', () => {
  const failed = session([branch, 'x'], {
    FAKE_CLAUDE_OUT: JSON.stringify({
      result: 'hit a limit',
      session_id: 'sess-3',
      is_error: true,
    }),
  });
  assert.equal(failed.status, 1);
  assert.equal(failed.stdout, 'hit a limit\nsession: sess-3\n');
  assert.equal(session([branch, 'x'], { FAKE_CLAUDE_EXIT: '2' }).status, 1);
  assert.equal(session([branch, 'x'], { FAKE_CLAUDE_OUT: 'not json' }).status, 1);
});

test('bad arguments and a failed oss:worktree stop before claude runs', () => {
  assert.equal(session([branch]).status, 1);
  assert.equal(session([branch, 'two', 'words']).status, 1);
  assert.equal(session([branch, 'x', '--bogus']).status, 1);
  assert.equal(session(['feat/other', 'x'], { FAKE_PNPM_FAIL: '1' }).status, 1);
  assert.deepEqual(callsOf('claude'), []);
});

test('--iterm2 outside iTerm2 fails with a clear message and runs nothing', () => {
  const run = session([branch, 'x', '--iterm2']);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /--iterm2 needs this command to run inside iTerm2/);
  assert.deepEqual(callsOf('osascript'), []);
  assert.deepEqual(callsOf('claude'), []);
});

test('--iterm2 splits the calling pane and hands it a command that survives any brief', () => {
  const brief = `it's "quoted" \\ $(touch ${sandbox}/pwned) \`id\` & " & do shell script "x\nsecond line\ttab`;
  const run = session([branch, brief, '--iterm2'], {
    TERM_PROGRAM: 'iTerm.app',
    ITERM_SESSION_ID: 'w0t0p0:ORIGIN-UUID',
  });
  assert.equal(run.status, 0, run.stderr);
  const [split] = callsOf('osascript');
  const [, appleScript, command, origin] = split.argv;
  assert.match(appleScript, /split vertically/);
  assert.equal(origin, 'ORIGIN-UUID');
  assert.ok(!command.includes('\n'));
  const sessionId = JSON.parse(readFileSync(stateFile(), 'utf8')).sessionId;
  assert.match(run.stdout, /session name: feat\+paired-change-oss/);
  assert.match(run.stdout, new RegExp(`session: ${sessionId}`));

  for (const shell of ['sh', 'bash', 'zsh'].filter(
    (name) => spawnSync('which', [name]).status === 0,
  )) {
    rmSync(calls, { force: true });
    execFileSync(shell, ['-c', command], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    });
    const [claude] = callsOf('claude');
    assert.equal(claude.cwd, worktree, shell);
    assert.equal(valueAfter(claude.argv, '-n'), 'feat+paired-change-oss', shell);
    assert.equal(valueAfter(claude.argv, '--session-id'), sessionId, shell);
    assert.ok(claude.argv.at(-1).endsWith(brief), shell);
    assert.ok(!existsSync(join(sandbox, 'pwned')), shell);
  }
});

test('--iterm2 resumes a stored session with the bare brief', () => {
  session([branch, 'first']);
  session([branch, 'follow up', '--iterm2'], { TERM_PROGRAM: 'iTerm.app' });
  const [, , command] = callsOf('osascript')[0].argv;
  assert.match(command, /claude --resume \$'sess-1' \$'follow up'$/);
});
