import { test } from 'node:test';
import assert from 'node:assert/strict';
import { latestReleaseTag, parseLsRemoteTags } from '../verify/remote-tags.mjs';

test('remote tags are the direct refs, peeled to their commit when annotated', () => {
  const output = [
    'aaa111\trefs/tags/v1.0.0',
    'bbb222\trefs/tags/v1.0.0^{}',
    'ccc333\trefs/tags/v0.9.0',
    'ddd444\trefs/heads/dev',
    '',
  ].join('\n');
  assert.deepEqual(parseLsRemoteTags(output), [
    { name: 'v1.0.0', sha: 'bbb222' },
    { name: 'v0.9.0', sha: 'ccc333' },
  ]);
});

test('an empty remote lists no tags', () => {
  assert.deepEqual(parseLsRemoteTags(''), []);
});

test('the latest release tag is the highest semver v tag and ignores other tags', () => {
  assert.equal(
    latestReleaseTag(['v0.2.0', 'v0.10.0', 'v0.9.1', 'nightly', 'v1.0.0-rc.1']),
    'v0.10.0',
  );
  assert.equal(latestReleaseTag(['nightly']), undefined);
  assert.equal(latestReleaseTag([]), undefined);
});
