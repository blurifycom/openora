import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../../', import.meta.url));
const repo = realpathSync(mkdtempSync(join(tmpdir(), 'sdlc-check-')));
const bin = realpathSync(mkdtempSync(join(tmpdir(), 'sdlc-check-bin-')));
after(() => {
  rmSync(repo, { recursive: true, force: true });
  rmSync(bin, { recursive: true, force: true });
});

const write = (path, content) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), content);
};
const copy = (path) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  copyFileSync(join(source, path), join(repo, path));
};
const stub = (name, script) => {
  writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`);
  chmodSync(join(bin, name), 0o755);
};
const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
const commit = (message) => {
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-q', '-m', message);
};

stub('pnpm', '[ "$1" = "$FAIL_STEP" ] && { echo "boom in $1"; exit 1; }; exit 0');
stub(
  'gitleaks',
  '[ -n "$LEAK_UNTRACKED" ] && [ "$1" = dir ] && { echo \'[{"File":"k","StartLine":1,"RuleID":"key"}]\'; exit 1; }; exit 0',
);
copy('tools/sdlc/check.mjs');
copy('.rulesync/roles.json');
copy('.github/pull_request_template.md');
write('packages/core/src/wallet/drizzle/0000_init.sql', 'select 1;\n');
git('init', '-q', '-b', 'dev');
commit('chore: base');
git('checkout', '-q', '-b', 'topic');

const check = (args = [], env = {}) => {
  const child = spawnSync(
    process.execPath,
    [join(repo, 'tools/sdlc/check.mjs'), '--base', 'dev', ...args],
    {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, ...env, PATH: `${bin}${delimiter}${process.env.PATH}` },
    },
  );
  const report = JSON.parse(child.stdout);
  const failed = Object.fromEntries(
    report.checks.filter((item) => !item.pass).map((item) => [item.name, item.lines]),
  );
  return { status: child.status, report, failed };
};

test('a clean branch passes and picks the billing verifier', () => {
  write('docs/note.md', 'note\n');
  const { status, report } = check();
  assert.equal(status, 0);
  assert.equal(report.pass, true);
  assert.deepEqual(report.moneyPaths, []);
  assert.equal(check([], { SDLC_BILLING: 'api' }).report.verifier.claude.model, 'claude-haiku-5-5');
});

test('a money path keeps the strong verifier on API billing', () => {
  write('packages/core/src/wallet/service/wallet.service.ts', 'export const a = 1;\n');
  const { report } = check(['--static'], { SDLC_BILLING: 'api' });
  assert.equal(report.moneyPaths.length, 1);
  assert.equal(report.verifier.claude.model, 'claude-opus-5-5');
});

test('a red CI command fails with its output', () => {
  const { status, failed } = check([], { FAIL_STEP: 'verify' });
  assert.equal(status, 1);
  assert.deepEqual(failed.verify, ['boom in verify']);
  assert.equal(check(['--static'], { FAIL_STEP: 'verify' }).status, 0);
});

test('edited migrations and locked paths fail until a person allows the lock', () => {
  write('packages/core/src/wallet/drizzle/0000_init.sql', 'select 2;\n');
  write('.husky/pre-commit', 'true\n');
  const { failed } = check(['--static']);
  assert.match(failed.generated[0], /0000_init\.sql/);
  assert.match(failed.locked[0], /\.husky/);
  assert.equal(check(['--static', '--allow-locked']).failed.locked, undefined);
  rmSync(join(repo, '.husky'), { recursive: true, force: true });
  write('packages/core/src/wallet/drizzle/0000_init.sql', 'select 1;\n');
});

test('a description missing a slot fails', () => {
  write('body.md', '## Goal\n\nx\n\n## 1. Decisions\n\nN/A: none\n');
  const { failed } = check(['--static', '--pr-body', join(repo, 'body.md')]);
  assert.ok(failed['pr-template'].some((line) => line.startsWith('missing slot: 14')));
  rmSync(join(repo, 'body.md'));
});

test('a secret in an untracked file and an unknown billing value fail', () => {
  write('scratch.txt', 'x\n');
  const { failed } = check(['--static'], { LEAK_UNTRACKED: '1', SDLC_BILLING: 'free' });
  assert.deepEqual(failed.gitleaks, ['k:1 key']);
  assert.match(failed.billing[0], /unknown billing/);
  rmSync(join(repo, 'scratch.txt'));
});
