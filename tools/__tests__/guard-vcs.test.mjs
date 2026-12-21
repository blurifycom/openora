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
import { after, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const hooks = fileURLToPath(new URL('../../.rulesync/hooks/', import.meta.url));
const hooksConfig = fileURLToPath(new URL('../../.rulesync/hooks.json', import.meta.url));
const repo = realpathSync(mkdtempSync(join(tmpdir(), 'guard-vcs-')));
const guard = join(repo, '.rulesync', 'hooks', 'guard-vcs.mjs');
const reviews = join(repo, '.claude', 'reviews');
const stampPath = join(repo, 'node_modules', '.cache', 'verify-head');

mkdirSync(join(repo, '.rulesync', 'hooks'), { recursive: true });
copyFileSync(join(hooks, '_shared.mjs'), join(repo, '.rulesync', 'hooks', '_shared.mjs'));
copyFileSync(join(hooks, 'guard-vcs.mjs'), guard);
writeFileSync(join(repo, '.gitignore'), 'node_modules\n.claude/*\n!.claude/settings.json\n');
mkdirSync(join(repo, '.claude'), { recursive: true });
writeFileSync(join(repo, '.claude', 'settings.json'), '{"hooks":"guard-vcs.mjs"}');
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
git('init', '-q', '-b', 'feat/x');
git('remote', 'add', 'origin', 'git@github.com:o/r.git');
git('add', '-A');
git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
const head = git('rev-parse', 'HEAD');
after(() => rmSync(repo, { recursive: true, force: true }));
beforeEach(() => {
  rmSync(reviews, { recursive: true, force: true });
  rmSync(stampPath, { force: true });
});

const run = (command) =>
  spawnSync('node', [guard], {
    cwd: repo,
    encoding: 'utf8',
    input: JSON.stringify({ tool_input: { command }, cwd: repo }),
  });
const exitCode = (command) => run(command).status;
const stamp = (lifecycleEvent) =>
  spawnSync('node', [guard, '--stamp'], {
    cwd: repo,
    env: { ...process.env, npm_lifecycle_event: lifecycleEvent },
  }).status;
const review = (verdict) => {
  mkdirSync(reviews, { recursive: true });
  writeFileSync(join(reviews, 'feat-x.json'), JSON.stringify({ sha: head, verdict }));
};
const approve = () => review('APPROVED');
const fakeGh = join(repo, 'node_modules', '.bin-test');
mkdirSync(fakeGh, { recursive: true });
writeFileSync(join(fakeGh, 'gh'), `#!/bin/sh\necho ${head}\n`, { mode: 0o755 });
const runWithGh = (command) =>
  spawnSync('node', [guard], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${fakeGh}:${process.env.PATH}` },
    input: JSON.stringify({ tool_input: { command }, cwd: repo }),
  });
const DENIED = 2;
const ALLOWED = 0;

const vcsHook = () =>
  JSON.parse(readFileSync(hooksConfig, 'utf8')).hooks.preToolUse.find((hook) =>
    hook.command.includes('guard-vcs.mjs'),
  ).command;

test('hooks.json runs guard-vcs once in place of the four guards it merges', () => {
  const commands = JSON.parse(readFileSync(hooksConfig, 'utf8'))
    .hooks.preToolUse.map((hook) => hook.command)
    .join('\n');
  assert.equal(commands.match(/guard-vcs\.mjs/g)?.length, 1);
  assert.doesNotMatch(commands, /guard-(?:mr|stack|comments)\.mjs/);
  for (const merged of ['guard-mr', 'guard-review', 'guard-stack', 'guard-comments']) {
    assert.equal(existsSync(join(hooks, `${merged}.mjs`)), false, merged);
  }
});

test('the vcs hook runs the main checkout copy, falls back to its guard-review, and denies without either or when one crashes', () => {
  const main = realpathSync(mkdtempSync(join(tmpdir(), 'guard-vcs-main-')));
  after(() => rmSync(main, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', main]);
  const mainHooks = join(main, '.rulesync', 'hooks');
  mkdirSync(mainHooks, { recursive: true });
  const runHook = () =>
    spawnSync('sh', ['-c', vcsHook()], { cwd: main, encoding: 'utf8', input: '{}' });
  const denied = runHook();
  assert.equal(denied.status, DENIED);
  assert.match(denied.stderr, /no guard-vcs hook/);
  writeFileSync(join(mainHooks, 'guard-review.mjs'), 'process.stdout.write("review");');
  assert.equal(runHook().stdout, 'review');
  writeFileSync(join(mainHooks, 'guard-review.mjs'), 'import "./missing.mjs";');
  assert.equal(runHook().status, DENIED);
  writeFileSync(join(mainHooks, 'guard-vcs.mjs'), 'process.stdout.write("vcs"); process.exit(2);');
  const vcs = runHook();
  assert.equal(vcs.stdout, 'vcs');
  assert.equal(vcs.status, DENIED);
  writeFileSync(join(mainHooks, 'guard-vcs.mjs'), 'process.exit(1);');
  assert.equal(runHook().status, DENIED);
});

test('reads and local work are allowed', () => {
  assert.equal(exitCode('git status'), ALLOWED);
  assert.equal(exitCode('gh pr view 5 --comments'), ALLOWED);
  assert.equal(exitCode('git commit -m "docs: gh pr create opens a draft"'), ALLOWED);
});

test('--stamp records the clean HEAD only inside pnpm verify', () => {
  assert.equal(stamp('test'), 1);
  assert.equal(existsSync(stampPath), false);
  assert.equal(stamp('verify'), 0);
  assert.equal(readFileSync(stampPath, 'utf8'), head);
});

test('opening a PR needs a verify stamp, then an approved review', () => {
  assert.match(run('gh pr create --fill').stderr, /run `pnpm verify`/);
  stamp('verify');
  assert.match(run('gh pr create --fill').stderr, /no review of commit/);
  review('NO-GO');
  assert.equal(exitCode('gh pr create --draft --fill'), ALLOWED);
  assert.equal(exitCode('gh pr create -d --fill'), ALLOWED);
  assert.match(run('gh pr create --fill').stderr, /no GO review/);
  for (const command of [
    'gh pr create --draft=false --fill',
    'gh pr create -t -d -b x',
    'gh pr create --title --draft -b x',
    'gh pr create --draft --draft=false --fill',
    'gh pr create -d --draft=false --fill',
    "bash -c 'gh pr create --draft --fill'",
    '"gh" pr create --fill',
    'G=gh; $G pr create --fill',
    'git rebase -x "gh pr create --fill" HEAD',
    'x=create; gh pr $x --fill',
    "gh pr create --draft --fill; bash -c 'gh pr create --fill'",
    'gh pr create --draft --fill; "gh" pr create --fill',
    'git commit --allow-empty -m "$(gh pr create --fill)"',
  ]) {
    assert.equal(exitCode(command), DENIED, command);
  }
  for (const command of [
    'gh pr create --title x --draft --fill',
    'gh pr create --draft --title "fix: gate gh pr ready on GO" --body-file f',
    `gh pr create --draft --title x --body "$(cat <<'EOF'\nRun gh pr ready and gh pr create.\nEOF\n)"`,
    "git commit -m 'fix: gate `gh pr ready` on GO'",
    'gh pr view 5 --json body',
    'gh pr checks 5 --watch',
    'gh api repos/o/r/pulls/$PR/comments',
    'gh -R $REPO pr view 5',
  ]) {
    assert.equal(exitCode(command), ALLOWED, command);
  }
  assert.equal(
    exitCode(`git commit -m "$(cat <<'EOF'\nfix: then gh pr create and gh pr ready\nEOF\n)"`),
    ALLOWED,
  );
  assert.equal(exitCode('gh api repos/o/r/pulls -f head=feat/x -f base=dev -f title=x'), DENIED);
});

test('a push needs an approved review and never reaches a shared branch', () => {
  assert.equal(exitCode('git push -u origin feat/x'), DENIED);
  review('NO-GO');
  assert.equal(exitCode('git push -u origin feat/x'), ALLOWED);
  approve();
  assert.equal(exitCode('git push -u origin feat/x'), ALLOWED);
  assert.match(run('git push origin HEAD:dev').stderr, /shared branch/);
  assert.match(run('git commit -m x && git push').stderr, /move HEAD/);
});

test('a hand merge is denied', () => {
  assert.match(run('gh pr merge 5 --squash').stderr, /merge bot merges/);
  assert.equal(exitCode('glab mr accept 2'), DENIED);
});

test('a PR may target a feature branch', () => {
  stamp('verify');
  approve();
  assert.equal(exitCode('gh pr create --base feat/a --fill'), ALLOWED);
  assert.equal(exitCode('gh pr edit 12 --base=feat/a'), ALLOWED);
});

test('marking a draft ready needs a GO review of the PR head', () => {
  assert.match(runWithGh('gh pr ready 5').stderr, /needs a GO review/);
  review('NO-GO');
  assert.match(runWithGh('gh pr ready').stderr, /needs-human/);
  for (const command of [
    'gh -R o/r pr ready 5',
    'gh pr ready https://github.com/o/r/pull/5',
    'gh pr ready feat/x',
    'timeout 30 gh pr ready 5',
    'sudo gh pr ready 5',
    'exec gh pr ready 5',
    'echo 5 | xargs gh pr ready',
    'eval "gh pr ready 5"',
    "bash -c 'gh pr ready 5'",
    'cd /tmp && gh pr ready 5',
    'gh pr ready 5; gh pr ready 6',
    'gh alias set rd "pr ready"',
    '$(echo gh) pr ready 5',
    'g\\h pr ready 5',
    '"gh" pr ready 5',
    'gh pr "ready" 5',
    "gh pr re''ady 5",
    'G=gh; $G pr ready 5',
    'nice -n 5 gh pr ready 5',
    '/usr/bin/env gh pr ready 5',
    'env -S "gh pr ready 5"',
    'GH_REPO=o/r gh pr ready 5',
    'git rebase -x "gh pr ready 5" HEAD',
    "git rebase --exec 'gh pr ready 5' HEAD",
    'x=ready; gh pr $x 5',
    'gh pr $(echo ready) 5',
    'p=pr; gh $p ready 5',
    'gh pr rea${E}dy 5',
    'x=ready; gh pr --repo=o/r $x 5',
    'x=ready; G=gh; $G pr $x 5',
    'git commit --allow-empty -m "$(gh pr ready 5)"',
    'git commit --allow-empty -m "`gh pr ready 5`"',
    'gh pr create --draft --fill --title "$(gh pr ready 5)"',
    'bash <<EOF\ngh pr ready 5\nEOF',
    "sh <<'X'\ngh pr ready 5\nX",
    'M=markPullRequest; gh api graphql -f query="mutation{${M}ReadyForReview(input:{}){clientMutationId}}"',
    "gh api graphql -f query='mutation{markPullRequest''ReadyForReview(input:{}){clientMutationId}}'",
  ]) {
    assert.equal(runWithGh(command).status, DENIED, command);
  }
  approve();
  assert.equal(runWithGh('gh pr ready 5').status, ALLOWED);
  assert.equal(runWithGh('gh -R o/r pr ready 5').status, ALLOWED);
  const outside = spawnSync('node', [guard], {
    cwd: tmpdir(),
    encoding: 'utf8',
    env: { ...process.env, PATH: `${fakeGh}:${process.env.PATH}` },
    input: JSON.stringify({ tool_input: { command: 'gh -R o/r pr ready 5' }, cwd: tmpdir() }),
  });
  assert.equal(outside.status, DENIED);
  rmSync(reviews, { recursive: true, force: true });
  assert.equal(runWithGh('gh pr ready 5 --undo').status, ALLOWED);
  assert.match(
    run(
      `gh api graphql -f query='mutation { markPullRequestReadyForReview(input: {}) { clientMutationId } }'`,
    ).stderr,
    /gh pr ready/,
  );
});

test('posting on a pull or merge request is denied, a reaction is not', () => {
  assert.match(run('gh pr comment 5 --body "fixed"').stderr, /never post/);
  assert.equal(exitCode('glab mr note 2 -m x'), DENIED);
  assert.equal(exitCode('gh api repos/o/r/pulls/comments/9/reactions -f content=+1'), ALLOWED);
});
