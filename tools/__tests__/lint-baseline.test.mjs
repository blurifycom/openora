import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BASELINE_FILE, currentViolations } from '../lint/_baseline.mjs';

const baseline = JSON.parse(readFileSync(BASELINE_FILE, 'utf8'));
const violations = currentViolations();

test('every lint baseline entry still violates its rule', () => {
  const stale = Object.entries(baseline).flatMap(([rule, keys]) =>
    keys.filter((key) => !violations.get(rule)?.has(key)).map((key) => `${rule} ${key}`),
  );
  assert.deepEqual(stale, [], 'Delete these entries from tools/lint/lint-baseline-rules.json');
});

test('every lint baseline list is sorted and free of duplicates', () => {
  for (const [rule, keys] of Object.entries(baseline)) {
    assert.deepEqual(keys, [...new Set(keys)].sort(), rule);
  }
});

test('every current violation is either fixed or listed in the lint baseline', () => {
  const unlisted = [...violations].flatMap(([rule, keys]) =>
    [...keys].filter((key) => !baseline[rule]?.includes(key)).map((key) => `${rule} ${key}`),
  );
  assert.deepEqual(unlisted, []);
});
