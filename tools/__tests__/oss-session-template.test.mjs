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
const ID1 = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';
const ID3 = '33333333-3333-4333-8333-333333333333';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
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
if (process.env.FAKE_PNPM_NOOP) process.exit(0);
const target = ${JSON.stringify(oss)} + '/.worktrees/' + process.argv[3].replaceAll('/', '+');
if (!existsSync(target)) execFileSync('git', ['-C', ${JSON.stringify(oss)}, 'worktree', 'add', '--quiet', '-b', process.argv[3], target]);`,
);
stub(
  'claude',
  `${record}
process.stdout.write(process.env.FAKE_CLAUDE_OUT ?? JSON.stringify({ result: 'opened a draft PR', session_id: '${ID1}', is_error: false }));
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
      ITERM_SESSION_ID: '',
      ...env,
    },
  });
const valueAfter = (argv, flag) => argv[argv.indexOf(flag) + 1];

const storeRaw = (sessionId) => writeFileSync(stateFile(), JSON.stringify({ sessionId }));

test('headless creates the worktree through oss:worktree, runs claude in it and stores the session id in its git dir', () => {
  const run = session([branch, 'add a currency filter']);
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(callsOf('pnpm')[0].argv, ['oss:worktree', branch]);
  const [claude] = callsOf('claude');
  assert.equal(claude.cwd, worktree);
  assert.equal(valueAfter(claude.argv, '--output-format'), 'json');
  assert.equal(valueAfter(claude.argv, '--permission-mode'), 'auto');
  assert.equal(valueAfter(claude.argv, '-n'), 'feat+paired-change-oss');
  assert.match(valueAfter(claude.argv, '--session-id'), UUID);
  assert.ok(!claude.argv.includes('--resume'));
  const prompt = valueAfter(claude.argv, '-p');
  assert.match(prompt, /paired OSS change/);
  assert.match(prompt, /no ticket id in any file/);
  assert.match(prompt, /deliver skill/);
  assert.match(prompt, /never add another worktree or branch/);
  assert.match(prompt, /open its PR, as a draft first/);
  assert.ok(prompt.endsWith('add a currency filter'));
  assert.equal(run.stdout, `opened a draft PR\nsession: ${ID1}\n`);
  assert.equal(JSON.parse(readFileSync(stateFile(), 'utf8')).sessionId, ID1);
  assert.equal(
    execFileSync('git', ['-C', worktree, 'status', '--porcelain'], { encoding: 'utf8' }),
    '',
  );
});

test('a stored session is resumed, and --fresh starts a new one', () => {
  session([branch, 'first']);
  session([branch, 'second'], {
    FAKE_CLAUDE_OUT: JSON.stringify({ result: 'ok', session_id: ID2 }),
  });
  assert.equal(valueAfter(callsOf('claude')[1].argv, '--resume'), ID1);
  assert.ok(!callsOf('claude')[1].argv.includes('--session-id'));
  assert.equal(JSON.parse(readFileSync(stateFile(), 'utf8')).sessionId, ID2);
  session([branch, '--fresh', 'third']);
  assert.ok(!callsOf('claude')[2].argv.includes('--resume'));
});

test('a run killed before its JSON keeps the pre-assigned id, so the next run resumes it', () => {
  const killed = session([branch, 'x'], { FAKE_CLAUDE_OUT: '', FAKE_CLAUDE_EXIT: '130' });
  assert.equal(killed.status, 1);
  const assigned = valueAfter(callsOf('claude')[0].argv, '--session-id');
  assert.match(killed.stderr, new RegExp(`rerun to resume session ${assigned}`));
  session([branch, 'again']);
  assert.equal(valueAfter(callsOf('claude')[1].argv, '--resume'), assigned);
});

test('a stored id that is not a session uuid is never passed to claude', () => {
  session([branch, 'first']);
  storeRaw('--dangerously-skip-permissions');
  session([branch, 'second']);
  const { argv } = callsOf('claude')[1];
  assert.ok(!argv.includes('--resume'));
  assert.ok(!argv.includes('--dangerously-skip-permissions'));
});

test('an is_error result or a failing claude exits non-zero', () => {
  const failed = session([branch, 'x'], {
    FAKE_CLAUDE_OUT: JSON.stringify({ result: 'hit a limit', session_id: ID3, is_error: true }),
  });
  assert.equal(failed.status, 1);
  assert.equal(failed.stdout, `hit a limit\nsession: ${ID3}\n`);
  assert.equal(session([branch, 'x'], { FAKE_CLAUDE_EXIT: '2' }).status, 1);
  const noJson = session([branch, 'x'], { FAKE_CLAUDE_OUT: 'not json' });
  assert.equal(noJson.status, 1);
  assert.match(noJson.stderr, /add --fresh/);
});

test('bad arguments stop before oss:worktree or claude runs', () => {
  for (const args of [
    [branch],
    [branch, 'two', 'words'],
    ['..', 'x'],
    ['.', 'x'],
    ['-x', 'x'],
    ['feat+x', 'x'],
    [branch, '--frsh'],
  ]) {
    assert.equal(session(args).status, 1, args.join(' '));
  }
  assert.deepEqual(callsOf('pnpm'), []);
  assert.deepEqual(callsOf('claude'), []);
});

test('a brief that starts with dashes is still the brief', () => {
  assert.equal(session([branch, '--dry-run support for withdrawals']).status, 0);
  assert.ok(
    valueAfter(callsOf('claude')[0].argv, '-p').endsWith('--dry-run support for withdrawals'),
  );
});

test('a failed oss:worktree, or one that leaves no worktree of the branch, stops before claude runs', () => {
  session([branch, 'first']);
  rmSync(calls, { force: true });
  assert.equal(session([branch, 'x'], { FAKE_PNPM_FAIL: '1' }).status, 1);
  assert.equal(session(['feat/elsewhere', 'x'], { FAKE_PNPM_NOOP: '1' }).status, 1);
  assert.deepEqual(callsOf('claude'), []);
});

test('--iterm2 outside an iTerm2 session fails with a clear message and runs nothing', () => {
  for (const env of [{}, { TERM_PROGRAM: 'iTerm.app' }]) {
    const run = session([branch, 'x', '--iterm2'], env);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /--iterm2 needs this command to run inside an iTerm2 session/);
  }
  assert.deepEqual(callsOf('pnpm'), []);
  assert.deepEqual(callsOf('osascript'), []);
});

const ITERM = { TERM_PROGRAM: 'iTerm.app', ITERM_SESSION_ID: 'w0t0p0:ORIGIN-UUID' };

test('--iterm2 splits the calling pane and hands it a command that survives any brief', () => {
  const brief = `it's "quoted" \\ $(touch ${sandbox}/pwned) \`id\` !! !$ & " & do shell script "x\nsecond line\ttab`;
  const run = session([branch, brief, '--iterm2'], ITERM);
  assert.equal(run.status, 0, run.stderr);
  const [split] = callsOf('osascript');
  const [, appleScript, command, origin] = split.argv;
  assert.match(appleScript, /split vertically/);
  assert.equal(origin, 'ORIGIN-UUID');
  assert.ok(!command.includes('\n'));
  assert.ok(!command.includes('!'));
  assert.ok(!command.includes("\\'"));
  const { sessionId } = JSON.parse(readFileSync(stateFile(), 'utf8'));
  assert.match(sessionId, UUID);
  assert.match(run.stdout, /session name: feat\+paired-change-oss/);
  assert.match(run.stdout, new RegExp(`session: ${sessionId}`));

  for (const shell of ['bash', 'zsh'].filter((name) => spawnSync('which', [name]).status === 0)) {
    rmSync(calls, { force: true });
    execFileSync(shell, ['-c', command], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    });
    const [claude] = callsOf('claude');
    assert.equal(claude.cwd, worktree, shell);
    assert.equal(valueAfter(claude.argv, '-n'), 'feat+paired-change-oss', shell);
    assert.equal(valueAfter(claude.argv, '--session-id'), sessionId, shell);
    assert.equal(valueAfter(claude.argv, '--permission-mode'), 'auto', shell);
    assert.ok(claude.argv.at(-1).endsWith(brief), shell);
    assert.ok(!existsSync(join(sandbox, 'pwned')), shell);
  }
});

test('--iterm2 resumes a stored session with a follow-up that cannot read as a flag', () => {
  session([branch, 'first']);
  session([branch, '-also add tests', '--iterm2'], ITERM);
  const [, , command] = callsOf('osascript')[0].argv;
  rmSync(calls, { force: true });
  execFileSync('bash', ['-c', command], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  });
  const [claude] = callsOf('claude');
  assert.equal(valueAfter(claude.argv, '--resume'), ID1);
  assert.match(claude.argv.at(-1), /^Follow-up brief from the consumer session:\n-also add tests$/);
});

test('oss:worktree rejects a branch that would resolve outside .worktrees', () => {
  const worktreeScript = join(consumer, 'tools', 'oss-worktree.mjs');
  writeFileSync(
    worktreeScript,
    readFileSync(
      fileURLToPath(new URL('../templates/consumer/tools/oss-worktree.mjs.tpl', import.meta.url)),
      'utf8',
    ).replaceAll('{{ossFromRoot}}', '../oss'),
  );
  for (const name of ['..', '.', '-x', 'feat+x']) {
    const run = spawnSync('node', [worktreeScript, name], { cwd: consumer, encoding: 'utf8' });
    assert.equal(run.status, 1, name);
    assert.match(run.stderr, /not a usable branch name/, name);
  }
});
