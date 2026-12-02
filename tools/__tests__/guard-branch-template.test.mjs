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
  symlinkSync,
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
    'git switch --create bad',
    'git checkout -bbad',
    'git -c core.x=y checkout -b bad',
    'FOO=1 git checkout -b bad',
    'git checkout -qb bad',
    'git checkout --orphan bad',
    'git branch bad',
    'git branch --track bad origin/dev',
    'git worktree add .claude/worktrees/feat+AB-1+x',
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
    "git checkout -b fix/AB-12/'y'",
    'git checkout dev',
    'git switch dev',
    'echo "git checkout -b bad"',
    'BR=feat/x; git checkout -b "$BR"',
    'git checkout -b $(cat name)',
    "cat > run.sh <<'EOF'\ngit checkout -b bad\nEOF\nchmod +x run.sh",
    `cd ${free} && git checkout -b anything`,
    'git branch -d bad',
    'git branch --list',
    'git worktree add .claude/worktrees/dev',
    'git worktree add --detach .claude/worktrees/x',
    'git worktree add .claude/worktrees/x fix/AB-12/y',
  ]) {
    assert.equal(run(ruled, command).status, 0, command);
  }
  assert.equal(run(free, 'git checkout -b anything').status, 0);
});

test('after worktree add the worktreeinclude files missing there are copied, present ones kept', () => {
  writeFileSync(
    join(ruled, '.worktreeinclude'),
    '# env\n.env\nconf\n../outside.env\napps/api/.env\nmissing.env\n',
  );
  mkdirSync(join(ruled, 'conf'));
  writeFileSync(join(ruled, 'conf', 'a.env'), 'A=1\n');
  writeFileSync(join(root, 'outside.env'), 'OUT=1\n');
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
  assert.equal(readFileSync(join(target, 'conf', 'a.env'), 'utf8'), 'A=1\n');
  assert.equal(existsSync(join(ruled, '.claude', 'worktrees', 'outside.env')), false);

  assert.match(JSON.parse(result.stdout).hookSpecificOutput.additionalContext, /apps\/api\/\.env/);
});

test('a worktree add that did not make a worktree copies nothing into the main checkout', () => {
  mkdirSync(join(ruled, 'apps', 'web'), { recursive: true });
  const result = run(ruled, 'git worktree add apps/web -b chore/AB-0/z', '--post');
  assert.equal(result.status, 0);
  assert.equal(existsSync(join(ruled, 'apps', 'web', '.env')), false);
});

test('a symlink the branch committed never carries a copy outside the worktree', () => {
  const outside = join(root, 'outside-dir');
  mkdirSync(outside);
  const target = join(ruled, '.claude', 'worktrees', 's');
  execFileSync('git', ['-C', ruled, 'worktree', 'add', '-q', '-b', 'chore/AB-0/s', target]);
  symlinkSync(outside, join(target, 'apps'));
  symlinkSync(join(root, 'dangling.env'), join(target, '.env'));
  const result = run(ruled, 'git worktree add -b chore/AB-0/s .claude/worktrees/s', '--post');
  assert.equal(result.status, 0);
  assert.equal(existsSync(join(outside, 'api', '.env')), false);
  assert.equal(existsSync(join(root, 'dangling.env')), false);
});
