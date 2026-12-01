import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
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
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const hooks = fileURLToPath(
  new URL('../templates/consumer/__dot__rulesync/hooks/', import.meta.url),
);
const root = realpathSync(mkdtempSync(join(tmpdir(), 'guard-branch-')));
after(() => rmSync(root, { recursive: true, force: true }));

const makeRepo = (name, sync) => {
  const repo = join(root, name);
  mkdirSync(join(repo, '.rulesync', 'hooks'), { recursive: true });
  for (const file of ['_shared.mjs', 'guard-branch.mjs']) {
    copyFileSync(join(hooks, file), join(repo, '.rulesync', 'hooks', file));
  }
  if (sync) {
    writeFileSync(join(repo, '.rulesync', 'sync.json'), JSON.stringify(sync));
  }
  execFileSync('git', ['init', '-q', '-b', 'dev', repo]);
  execFileSync('git', ['-C', repo, 'commit', '-q', '--allow-empty', '-m', 'init'], {
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@t',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@t',
    },
  });
  return repo;
};

const ruled = makeRepo('ruled', { branchPattern: '^(feat|fix|chore)/[A-Z]{2,}-[0-9]+/.+$' });
const free = makeRepo('free', { vars: {} });

const run = (repo, command, ...flags) =>
  spawnSync(process.execPath, [join(repo, '.rulesync', 'hooks', 'guard-branch.mjs'), ...flags], {
    cwd: repo,
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: repo }),
    encoding: 'utf8',
  });

test('a new branch name outside the pattern is denied before the branch exists', () => {
  for (const command of [
    'git worktree add -b docs/foo .claude/worktrees/x',
    'git checkout -b feature-x',
    'git switch -c chore/x',
    'git branch -m old fix/no-ticket',
    `git -C ${ruled} worktree add .claude/worktrees/y -b bad`,
    'pnpm install && git checkout -b nope',
  ]) {
    const result = run(ruled, command);
    assert.equal(result.status, 2, command);
    assert.match(result.stderr, /branch rule/);
  }
});

test('a matching name, a shared branch, a plain checkout or a repo with no pattern passes', () => {
  for (const command of [
    'git worktree add -b chore/AB-0/ok .claude/worktrees/ok',
    'git checkout -b fix/AB-12/y',
    'git checkout dev',
    'git switch dev',
    'echo "git checkout -b bad"',
  ]) {
    assert.equal(run(ruled, command).status, 0, command);
  }
  assert.equal(run(free, 'git checkout -b anything').status, 0);
});

test('after worktree add the worktreeinclude files missing there are copied, present ones kept', () => {
  writeFileSync(join(ruled, '.worktreeinclude'), '# env\n.env\napps/api/.env\nmissing.env\n');
  writeFileSync(join(ruled, '.env'), 'ROOT=1\n');
  mkdirSync(join(ruled, 'apps', 'api'), { recursive: true });
  writeFileSync(join(ruled, 'apps', 'api', '.env'), 'API=1\n');
  const target = join(ruled, '.claude', 'worktrees', 'w');
  execFileSync('git', ['-C', ruled, 'worktree', 'add', '-q', '-b', 'chore/AB-0/w', target]);
  writeFileSync(join(target, '.env'), 'KEEP=1\n');
  const result = run(ruled, 'git worktree add -b chore/AB-0/w .claude/worktrees/w', '--post');
  assert.equal(result.status, 0);
  assert.equal(readFileSync(join(target, '.env'), 'utf8'), 'KEEP=1\n');
  assert.equal(readFileSync(join(target, 'apps', 'api', '.env'), 'utf8'), 'API=1\n');
  assert.equal(existsSync(join(target, 'missing.env')), false);
  assert.match(JSON.parse(result.stdout).hookSpecificOutput.additionalContext, /apps\/api\/\.env/);
});
