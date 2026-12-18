import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BASELINE_FILE, LIST_KEYS_ENV } from '../lint/_baseline.mjs';

const OXLINT = resolve('node_modules/.bin/oxlint');
const KEY_TAG = /\[baseline-key (\S+) (.+)\]$/;

function currentViolations() {
  let output;
  try {
    output = execFileSync(OXLINT, ['--format', 'json', '.'], {
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      env: { ...process.env, [LIST_KEYS_ENV]: '1' },
    });
  } catch (error) {
    output = error.stdout;
  }
  const violations = new Map();
  for (const diagnostic of JSON.parse(output).diagnostics) {
    const match = diagnostic.message.match(KEY_TAG);
    if (!match) {
      continue;
    }
    if (!violations.has(match[1])) {
      violations.set(match[1], new Set());
    }
    violations.get(match[1]).add(match[2]);
  }
  return violations;
}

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
