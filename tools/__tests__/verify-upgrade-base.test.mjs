import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { selectUpgradeBase } from '../verify/upgrade-base.mjs';

const SCRIPT = fileURLToPath(new URL('../verify/upgrade-base.mjs', import.meta.url));

test('an upgrade starts from the PR base sha', () => {
  assert.equal(selectUpgradeBase('abc123'), 'abc123');
  assert.throws(() => selectUpgradeBase(undefined), /base sha/);
  assert.throws(() => selectUpgradeBase(''), /base sha/);
});

test('the script prints the base sha it is given', () => {
  const result = spawnSync('node', [SCRIPT, '--base-sha', 'abc123'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'abc123');
});

test('the script rejects an unknown flag or a missing value', () => {
  const result = spawnSync('node', [SCRIPT, '--event', 'push'], { encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /usage: upgrade-base.mjs --base-sha <sha>/);
});
