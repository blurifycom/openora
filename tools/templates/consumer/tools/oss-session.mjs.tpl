#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const mainCheckoutOf = (dir) => {
  try {
    const pointer = readFileSync(join(dir, '.git'), 'utf8');
    const gitdir = pointer.match(/^gitdir:\s*(.*[/\\]worktrees[/\\][^/\\]+?)\s*$/m)?.[1];
    return gitdir ? resolve(dir, gitdir, '..', '..', '..') : dir;
  } catch {
    return dir;
  }
};

const OSS = resolve(mainCheckoutOf(process.cwd()), '{{ossFromRoot}}');
const USAGE = 'usage: pnpm oss:session <branch> "<brief>" [--iterm2] [--fresh]';
const FLAGS = ['--iterm2', '--fresh'];

const say = (line) => process.stdout.write(`${line}\n`);
const die = (message) => {
  process.stderr.write(`oss:session - ${message}\n`);
  process.exit(1);
};

const args = process.argv.slice(2);
const flags = new Set(args.filter((arg) => arg.startsWith('--')));
const positional = args.filter((arg) => !arg.startsWith('--'));
const [branch, brief] = positional;
const unknown = [...flags].filter((flag) => !FLAGS.includes(flag));
if (unknown.length > 0) {
  die(`unknown flag ${unknown.join(' ')} - ${USAGE}`);
}
if (positional.length > 2) {
  die(`the brief must be one quoted argument - ${USAGE}`);
}
if (!branch || !brief?.trim()) {
  die(USAGE);
}
const iterm2 = flags.has('--iterm2');
const fresh = flags.has('--fresh');

if (iterm2 && process.env.TERM_PROGRAM !== 'iTerm.app') {
  die(
    `--iterm2 needs this command to run inside iTerm2 (TERM_PROGRAM is ${process.env.TERM_PROGRAM ?? 'unset'}). Drop --iterm2 to run the session headless.`,
  );
}

const slug = branch.replaceAll('/', '+');
const worktree = join(OSS, '.worktrees', slug);
const name = `${slug}-oss`;

const ensured = spawnSync('pnpm', ['oss:worktree', branch], { stdio: ['ignore', 2, 2] });
if (ensured.status !== 0 || !existsSync(worktree)) {
  die(`pnpm oss:worktree ${branch} did not leave a worktree at ${worktree}.`);
}

const gitDir = resolve(
  worktree,
  execFileSync('git', ['-C', worktree, 'rev-parse', '--git-dir'], { encoding: 'utf8' }).trim(),
);
const stateFile = join(gitDir, 'oss-session.json');
const readStoredId = () => {
  try {
    const { sessionId } = JSON.parse(readFileSync(stateFile, 'utf8'));
    return typeof sessionId === 'string' && sessionId ? sessionId : undefined;
  } catch {
    return undefined;
  }
};
const storeId = (sessionId) =>
  writeFileSync(stateFile, `${JSON.stringify({ sessionId, branch, name }, null, 2)}\n`);
const storedId = fresh ? undefined : readStoredId();

const PREAMBLE = [
  `This is a paired OSS change requested by a session in a consumer repo. This worktree is on branch ${branch}: the same branch name in both repos pairs the two requests, so keep it.`,
  "Follow this repo's rules: AGENTS.md, .rulesync/rules/ and docs/standards/.",
  'This repo is public: no consumer, operator or client name and no ticket id in any file. A ticket id goes only in the commit message and the PR description.',
  "When done, open a draft PR per this repo's delivery standard, and end your reply with the PR url, the branch, and a short summary of what changed and what the consumer must do.",
].join(' ');
const prompt = `${PREAMBLE}\n\nBrief:\n${brief}`;

const shellQuote = (value) =>
  `$'${value.replace(/[\\']/g, (char) => `\\${char}`).replace(/[\u0000-\u001f\u007f]/g, (char) => `\\x${char.charCodeAt(0).toString(16).padStart(2, '0')}`)}'`;

const ITERM_SPLIT = `on run argv
  set command to item 1 of argv
  set origin to item 2 of argv
  tell application "iTerm2"
    set source to current session of current window
    repeat with w in windows
      repeat with t in tabs of w
        repeat with s in sessions of t
          if unique id of s is origin then set source to s
        end repeat
      end repeat
    end repeat
    tell source to set pane to (split vertically with default profile)
    tell pane to write text command
  end tell
end run`;

if (iterm2) {
  const sessionId = storedId ?? randomUUID();
  const claude = storedId
    ? ['claude', '--resume', shellQuote(storedId), shellQuote(brief)]
    : [
        'claude',
        '-n',
        shellQuote(name),
        '--session-id',
        shellQuote(sessionId),
        '--permission-mode',
        'auto',
        shellQuote(prompt),
      ];
  const command = `cd ${shellQuote(worktree)} && ${claude.join(' ')}`;
  const origin = process.env.ITERM_SESSION_ID?.split(':').pop() ?? '';
  const split = spawnSync('osascript', ['-e', ITERM_SPLIT, command, origin], {
    stdio: ['ignore', 'ignore', 'pipe'],
    encoding: 'utf8',
  });
  if (split.status !== 0) {
    die(`osascript could not split the iTerm2 session: ${split.stderr.trim()}`);
  }
  storeId(sessionId);
  say(`session name: ${name}`);
  say(`session: ${sessionId}`);
  process.exit(0);
}

const claudeArgs = [
  '-p',
  prompt,
  '--output-format',
  'json',
  '--permission-mode',
  'auto',
  '-n',
  name,
];
if (storedId) {
  claudeArgs.push('--resume', storedId);
}
const run = spawnSync('claude', claudeArgs, {
  cwd: worktree,
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'inherit'],
  maxBuffer: 64 * 1024 * 1024,
});
if (run.error) {
  die(`could not start claude: ${run.error.message}`);
}

const parse = (text) => {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' ? value : undefined;
  } catch {
    return undefined;
  }
};
const output = parse(run.stdout ?? '');
if (!output) {
  die(`claude exited ${run.status} without a JSON result:\n${(run.stdout ?? '').trim()}`);
}
if (typeof output.session_id === 'string' && output.session_id) {
  storeId(output.session_id);
}
if (typeof output.result === 'string') {
  say(output.result);
}
say(`session: ${output.session_id ?? 'unknown'}`);
process.exit(run.status === 0 && !output.is_error ? 0 : 1);
