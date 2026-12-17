#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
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
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const say = (line) => process.stdout.write(`${line}\n`);
const die = (message) => {
  process.stderr.write(`oss:session - ${message}\n`);
  process.exit(1);
};

const args = process.argv.slice(2);
const flags = new Set(args.filter((arg) => FLAGS.includes(arg)));
const positional = args.filter((arg) => !FLAGS.includes(arg));
const [branch, brief] = positional;
if (positional.length > 2) {
  die(`the brief must be one quoted argument - ${USAGE}`);
}
if (!branch || !brief?.trim()) {
  die(USAGE);
}
if (/^--[a-z0-9-]+$/i.test(brief)) {
  die(`${brief} is not a flag of oss:session and too short for a brief - ${USAGE}`);
}
const validBranch =
  !branch.includes('+') &&
  spawnSync('git', ['check-ref-format', '--branch', branch], { stdio: 'ignore' }).status === 0;
if (!validBranch) {
  die(
    `${branch} is not a usable branch name: it must pass git check-ref-format --branch and hold no +.`,
  );
}
const iterm2 = flags.has('--iterm2');
const fresh = flags.has('--fresh');
const origin = process.env.ITERM_SESSION_ID?.split(':').pop() ?? '';

if (iterm2 && (process.env.TERM_PROGRAM !== 'iTerm.app' || !origin)) {
  die(
    `--iterm2 needs this command to run inside an iTerm2 session (TERM_PROGRAM is ${process.env.TERM_PROGRAM ?? 'unset'}, ITERM_SESSION_ID is ${origin ? 'set' : 'unset'}). Drop --iterm2 to run the session headless.`,
  );
}

const slug = branch.replaceAll('/', '+');
const worktree = join(OSS, '.worktrees', slug);
const name = `${slug}-oss`;

const ensured = spawnSync('pnpm', ['oss:worktree', branch], { stdio: ['ignore', 2, 2] });
if (ensured.status !== 0) {
  die(`pnpm oss:worktree ${branch} failed.`);
}
const gitOf = (...gitArgs) => {
  try {
    return execFileSync('git', ['-C', worktree, ...gitArgs], {
      encoding: 'utf8',
      stdio: 'pipe',
    }).trim();
  } catch {
    return '';
  }
};
const toplevel = gitOf('rev-parse', '--show-toplevel');
if (
  !toplevel ||
  realpathSync(toplevel) !== realpathSync(worktree) ||
  gitOf('branch', '--show-current') !== branch
) {
  die(`pnpm oss:worktree ${branch} did not leave a worktree of ${branch} at ${worktree}.`);
}

const stateFile = join(resolve(worktree, gitOf('rev-parse', '--git-dir')), 'oss-session.json');
const readStoredId = () => {
  try {
    const { sessionId } = JSON.parse(readFileSync(stateFile, 'utf8'));
    return typeof sessionId === 'string' && SESSION_ID.test(sessionId) ? sessionId : undefined;
  } catch {
    return undefined;
  }
};
const storeId = (id) =>
  writeFileSync(stateFile, `${JSON.stringify({ sessionId: id, branch, name }, null, 2)}\n`);
const storedId = fresh ? undefined : readStoredId();
const sessionId = storedId ?? randomUUID();

const PREAMBLE = [
  `This is a paired OSS change requested by a session in a consumer repo. This worktree is on branch ${branch}: the same branch name in both repos pairs the two requests, so keep it. This worktree is the ship worktree: build, test and commit in it, never add another worktree or branch.`,
  "Follow this repo's rules: AGENTS.md, .rulesync/rules/ and docs/standards/.",
  'This repo is public: no consumer, operator or client name and no ticket id in any file. A ticket id goes only in the commit message and the PR description.',
  `Deliver it with this repo's deliver skill on the brief below, nobody in the loop; this request is the confirmation to push ${branch} and open its PR, as a draft first, per this repo's delivery standard.`,
  'End your reply with the PR url, the branch, and a short summary of what changed and what the consumer must do.',
].join(' ');
const prompt = `${PREAMBLE}\n\nBrief:\n${brief}`;
const followUp = `Follow-up brief from the consumer session:\n${brief}`;

const shellQuote = (value) =>
  `$'${value.replace(/[\u0000-\u001f\u007f!'\\]/g, (char) => `\\x${char.charCodeAt(0).toString(16).padStart(2, '0')}`)}'`;

const ITERM_SPLIT = `on run argv
  set command to item 1 of argv
  set origin to item 2 of argv
  tell application "iTerm2"
    repeat with w in windows
      repeat with t in tabs of w
        repeat with s in sessions of t
          if unique id of s is origin then
            tell s to set pane to (split vertically with default profile)
            tell pane to write text command
            return
          end if
        end repeat
      end repeat
    end repeat
  end tell
  error "no iTerm2 session with id " & origin
end run`;

if (iterm2) {
  const claude = storedId
    ? ['claude', '--resume', shellQuote(storedId), shellQuote(followUp)]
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
  ...(storedId ? ['--resume', storedId] : ['--session-id', sessionId]),
];
storeId(sessionId);
const run = spawnSync('claude', claudeArgs, {
  cwd: worktree,
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'inherit'],
  maxBuffer: 64 * 1024 * 1024,
});
const retry = storedId
  ? `rerun to resume session ${storedId}, or add --fresh if claude no longer finds it`
  : `rerun to resume session ${sessionId}, or add --fresh if claude never started it`;
if (run.error) {
  die(`claude did not finish (${run.error.message}) - ${retry}.`);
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
  die(
    `claude exited ${run.status} without a JSON result - ${retry}.\n${(run.stdout ?? '').trim()}`,
  );
}
const resultId =
  typeof output.session_id === 'string' && SESSION_ID.test(output.session_id)
    ? output.session_id
    : sessionId;
storeId(resultId);
if (typeof output.result === 'string') {
  say(output.result);
}
say(`session: ${resultId}`);
process.exit(run.status === 0 && !output.is_error ? 0 : 1);
