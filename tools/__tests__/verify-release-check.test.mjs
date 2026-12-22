import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  bumpsFromStatus,
  evaluateRelease,
  isNotFound,
  labelBumpOf,
  prNumbersFrom,
} from '../verify/release-check.mjs';

const SCRIPT = fileURLToPath(new URL('../verify/release-check.mjs', import.meta.url));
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

function fixture(setup) {
  const root = mkdtempSync(join(tmpdir(), 'release-check-test-'));
  const remote = join(root, 'origin.git');
  const work = join(root, 'work');
  git(root, ['init', '--bare', '--initial-branch=dev', remote]);
  git(root, ['init', '--initial-branch=dev', work]);
  git(work, ['remote', 'add', 'origin', remote]);
  setup(work);
  return { root, work };
}

function runCheck(cwd) {
  return spawnSync('node', [SCRIPT], {
    cwd,
    env: { ...GIT_ENV, GITHUB_REPOSITORY: 'fixture/fixture' },
    encoding: 'utf8',
  });
}

test('the label bump is the highest semver label, none without one', () => {
  assert.equal(labelBumpOf(['risk:money', 'semver:minor']), 'minor');
  assert.equal(labelBumpOf(['semver:patch', 'semver:major']), 'major');
  assert.equal(labelBumpOf(['risk:low']), 'none');
});

test('PR numbers come from squash subjects and are unique and sorted', () => {
  assert.deepEqual(
    prNumbersFrom(['feat: x (#12)', 'fix: y (#3)', 'chore: z (#12)', 'no number']),
    [3, 12],
  );
});

test('changeset bumps are read from the status releases', () => {
  assert.deepEqual(bumpsFromStatus({ releases: [{ name: 'a', type: 'minor' }] }), ['minor']);
  assert.deepEqual(bumpsFromStatus({}), []);
});

test('a missing pull request is recognised from the gh api error text', () => {
  assert.equal(isNotFound('gh: Not Found (HTTP 404)'), true);
  assert.equal(isNotFound('gh: Bad credentials (HTTP 401)'), false);
});

test('no previous release passes without reading PRs', () => {
  const result = evaluateRelease({
    previousTag: null,
    merged: [{ number: 1, labels: [] }],
    changesetBumps: [],
  });
  assert.deepEqual(result.problems, []);
});

test('a merged PR without a semver label fails', () => {
  const result = evaluateRelease({
    previousTag: 'v1.0.0',
    merged: [{ number: 7, labels: ['risk:low'] }],
    changesetBumps: ['patch'],
  });
  assert.deepEqual(result.problems, ['#7 has no semver:* label']);
});

test('pending changesets lower than the highest merged label fail', () => {
  const result = evaluateRelease({
    previousTag: 'v1.0.0',
    merged: [
      { number: 7, labels: ['semver:patch'] },
      { number: 8, labels: ['semver:minor'] },
    ],
    changesetBumps: ['patch'],
  });
  assert.equal(result.labelBump, 'minor');
  assert.equal(result.changesetBump, 'patch');
  assert.deepEqual(result.problems, [
    'pending changesets give patch but the merged PRs since v1.0.0 require minor',
  ]);
});

test('changesets that match or exceed the labels pass', () => {
  const matching = evaluateRelease({
    previousTag: 'v1.0.0',
    merged: [{ number: 8, labels: ['semver:minor'] }],
    changesetBumps: ['minor'],
  });
  assert.deepEqual(matching.problems, []);
  const exceeding = evaluateRelease({
    previousTag: 'v1.0.0',
    merged: [{ number: 8, labels: ['semver:patch'] }],
    changesetBumps: ['major'],
  });
  assert.deepEqual(exceeding.problems, []);
  const none = evaluateRelease({ previousTag: 'v1.0.0', merged: [], changesetBumps: [] });
  assert.deepEqual(none.problems, []);
});

test('with no remote tag a local-only tag is ignored and the check passes', () => {
  const { root, work } = fixture((dir) => {
    commit(dir, 'chore: base');
    git(dir, ['tag', 'v0.1.0']);
    commit(dir, 'feat: next');
  });
  try {
    const result = runCheck(work);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /no previous release, nothing to reconcile/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the previous release is the remote tag, not a newer local-only tag', () => {
  const { root, work } = fixture((dir) => {
    commit(dir, 'chore: base');
    git(dir, ['tag', 'v1.0.0']);
    git(dir, ['push', 'origin', 'v1.0.0']);
    commit(dir, 'chore: after release');
    git(dir, ['tag', 'v2.0.0']);
  });
  try {
    const result = runCheck(work);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /since v1\.0\.0, 0 merged PR\(s\)/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
