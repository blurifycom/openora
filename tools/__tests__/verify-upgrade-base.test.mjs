import { test } from 'node:test';
import assert from 'node:assert/strict';
import { latestReleaseTag, selectUpgradeBase } from '../verify/upgrade-base.mjs';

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
