import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { latestReleaseTag, selectUpgradeBase } from '../verify/upgrade-base.mjs';

const SCRIPT = fileURLToPath(new URL('../verify/upgrade-base.mjs', import.meta.url));
const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
};

function git(cwd, args) {
  return execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], {
    cwd,
    env: GIT_ENV,
    encoding: 'utf8',
  });
}

function commit(cwd, subject) {
  writeFileSync(join(cwd, 'file.txt'), `${subject}\n${Math.random()}\n`);
  git(cwd, ['add', 'file.txt']);
  git(cwd, ['commit', '-m', subject]);
}

test('the latest release tag is the highest semver v tag and ignores other tags', () => {
  assert.equal(
    latestReleaseTag(['v0.2.0', 'v0.10.0', 'v0.9.1', 'nightly', 'v1.0.0-rc.1']),
    'v0.10.0',
  );
  assert.equal(latestReleaseTag(['nightly']), undefined);
  assert.equal(latestReleaseTag([]), undefined);
});

test('a pull request upgrades from its base sha', () => {
  assert.equal(
    selectUpgradeBase({ event: 'pull_request', baseSha: 'abc123', tags: ['v1.0.0'] }),
    'abc123',
  );
  assert.throws(() => selectUpgradeBase({ event: 'pull_request', tags: [] }), /base sha/);
});

test('a push to dev upgrades from the latest release tag, else the parent commit', () => {
  assert.equal(selectUpgradeBase({ event: 'push', tags: ['v0.3.0', 'v0.4.0'] }), 'v0.4.0');
  assert.equal(selectUpgradeBase({ event: 'push', tags: [] }), 'HEAD~1');
});

test('any other event has no upgrade base', () => {
  assert.throws(() => selectUpgradeBase({ event: 'merge_group', tags: [] }), /no upgrade base/);
});

test('the script takes the upgrade base from the remote tags, ignoring local-only tags', () => {
  const root = mkdtempSync(join(tmpdir(), 'upgrade-base-test-'));
  const remote = join(root, 'origin.git');
  const work = join(root, 'work');
  try {
    git(root, ['init', '--bare', remote]);
    git(root, ['init', work]);
    git(work, ['remote', 'add', 'origin', remote]);
    commit(work, 'chore: base');
    git(work, ['tag', 'v1.0.0']);
    git(work, ['push', 'origin', 'v1.0.0']);
    commit(work, 'chore: local only');
    git(work, ['tag', 'v2.0.0']);
    const result = spawnSync('node', [SCRIPT, '--event', 'push'], { cwd: work, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), 'v1.0.0');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the script falls back to the parent commit when the remote has no release tag', () => {
  const root = mkdtempSync(join(tmpdir(), 'upgrade-base-test-'));
  const remote = join(root, 'origin.git');
  const work = join(root, 'work');
  try {
    git(root, ['init', '--bare', remote]);
    git(root, ['init', work]);
    git(work, ['remote', 'add', 'origin', remote]);
    commit(work, 'chore: base');
    git(work, ['tag', 'v0.1.0']);
    const result = spawnSync('node', [SCRIPT, '--event', 'push'], { cwd: work, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), 'HEAD~1');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
