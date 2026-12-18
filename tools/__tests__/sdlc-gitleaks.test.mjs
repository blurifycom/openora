import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fixture } from './sdlc-repo.mjs';

const DEFAULTS = '[extend]\nuseDefault = true\n';
const BASE_RULES = '[allowlist]\npaths = ["^base-only/"]\n';

const scan = ({ baseFiles = {}, branchFiles = {}, untracked = {} } = {}) => {
  const sdlc = fixture({
    copy: [['tools/sdlc'], ['.rulesync/roles.json']],
    files: baseFiles,
    scripts: { verify: 'true' },
  });
  for (const [path, content] of Object.entries(branchFiles)) {
    sdlc.put(path, content);
  }
  if (Object.keys(branchFiles).length > 0) {
    sdlc.commit('feat: x');
  }
  for (const [path, content] of Object.entries(untracked)) {
    sdlc.put(path, content);
  }
  const log = join(sdlc.temp, 'gitleaks.log');
  sdlc.check(['build', '--static'], { GITLEAKS_LOG: log });
  const text = readFileSync(log, 'utf8');
  const invocations = text.split(/^(?=ARGV )/m).filter(Boolean);
  return { sdlc, invocations, text };
};

const argument = (invocation, flag) =>
  invocation
    .split('\n')[0]
    .split(' ')
    .at(invocation.split('\n')[0].split(' ').indexOf(flag) + 1);

test('gitleaks scans with a config and an ignore file from outside the checkout', () => {
  const { sdlc, invocations } = scan({ untracked: { 'notes.txt': 'draft\n' } });
  assert.ok(invocations.length >= 4);
  for (const invocation of invocations) {
    for (const flag of ['--config', '--gitleaks-ignore-path']) {
      const path = argument(invocation, flag);
      assert.ok(path && !path.startsWith(sdlc.repo), `${flag} in ${invocation.split('\n')[0]}`);
    }
  }
  assert.ok(invocations.some((invocation) => invocation.startsWith('ARGV dir notes.txt')));
});

test('a branch cannot allowlist its own secret with .gitleaks.toml', () => {
  const { sdlc, invocations, text } = scan({
    branchFiles: { '.gitleaks.toml': '[allowlist]\npaths = ["^branch-only/"]\n' },
  });
  const locked = sdlc.check(['build', '--static']);
  assert.deepEqual(
    locked.lines('locked').map((line) => line.split(':')[0]),
    ['.gitleaks.toml'],
  );
  assert.ok(text.includes(DEFAULTS));
  assert.ok(!text.includes('branch-only'));
  assert.equal(existsSync(argument(invocations[0], '--gitleaks-ignore-path')), false);
});

test('gitleaks fails when the scanned directory holds a .gitleaksignore the base tip lacks', () => {
  for (const place of ['committed', 'untracked']) {
    const sdlc = fixture({
      copy: [['tools/sdlc'], ['.rulesync/roles.json']],
      scripts: { verify: 'true' },
    });
    sdlc.put('.gitleaksignore', 'a:b:c:1\n');
    if (place === 'committed') {
      sdlc.commit('feat: x');
    }
    const log = join(sdlc.temp, 'gitleaks.log');
    const run = sdlc.check(['build', '--static'], { GITLEAKS_LOG: log });
    assert.ok(run.failed.includes('gitleaks'), place);
    assert.match(run.lines('gitleaks').join('\n'), /\.gitleaksignore differs from the base tip/);
    assert.equal(existsSync(log), false, place);
  }
});

test('gitleaks accepts a .gitleaksignore identical to the base tip copy', () => {
  const { sdlc } = scan({ baseFiles: { '.gitleaksignore': 'a:b:c:1\n' } });
  assert.ok(!sdlc.check(['build', '--static']).failed.includes('gitleaks'));
});

test('the config of the base tip is the one gitleaks reads, and the temp files are removed', () => {
  const { invocations, text } = scan({
    baseFiles: { '.gitleaks.toml': BASE_RULES },
    branchFiles: { '.gitleaks.toml': '[allowlist]\npaths = ["^branch-only/"]\n' },
  });
  assert.ok(text.includes(BASE_RULES));
  assert.ok(!text.includes('branch-only'));
  assert.equal(existsSync(argument(invocations[0], '--config')), false);
});

test('gitleaks reads git attributes from the base tip and ignores gitleaks:allow markers', () => {
  const { invocations, text } = scan({
    branchFiles: { '.gitattributes': '* -diff\n' },
  });
  for (const invocation of invocations) {
    assert.ok(invocation.split('\n')[0].split(' ').includes('--ignore-gitleaks-allow'));
  }
  assert.match(text, /^ATTR dev$/m);
});
