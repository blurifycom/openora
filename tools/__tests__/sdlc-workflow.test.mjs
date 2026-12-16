import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { root } from './sdlc-repo.mjs';

const read = (path) => readFileSync(join(root, path), 'utf8');

const job = (name) => {
  const lines = read('.github/workflows/ci.yml').split('\n');
  const start = lines.findIndex((line) => line === `  ${name}:`);
  assert.notEqual(start, -1, `job ${name} is missing`);
  const length = lines.slice(start + 1).findIndex((line) => /^ {2}\S/.test(line));
  return lines.slice(start, length === -1 ? undefined : start + 1 + length).join('\n');
};

test('the sdlc job runs no code of the pull request before the check', () => {
  const sdlc = job('sdlc');
  assert.doesNotMatch(sdlc, /actions\/bootstrap/);
  assert.doesNotMatch(sdlc, /pnpm/);
  assert.doesNotMatch(sdlc, /npm (ci|install)/);
});

test('the sdlc job pins the same setup-node as bootstrap and clears NODE_OPTIONS for the check', () => {
  const pin = read('.github/actions/bootstrap/action.yml').match(
    /actions\/setup-node@[0-9a-f]{40}/,
  );
  assert.ok(pin);
  const sdlc = job('sdlc');
  assert.ok(sdlc.includes(pin[0]));
  const check = sdlc.slice(sdlc.indexOf('- name: Check'));
  assert.match(check, /NODE_OPTIONS: ''/);
});

test('the sdlc job runs again when the pull request body is edited', () => {
  assert.doesNotMatch(job('sdlc'), /action != 'edited'/);
  assert.match(job('checks'), /action != 'edited'/);
});
