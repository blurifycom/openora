import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  bumpsFromStatus,
  evaluateRelease,
  labelBumpOf,
  prNumbersFrom,
} from '../verify/release-check.mjs';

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
