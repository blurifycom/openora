import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fixture, root } from './sdlc-repo.mjs';

const roles = readFileSync(
  join(root, 'tools/templates/consumer/__dot__rulesync/roles.json.tpl'),
  'utf8',
).replace('{{mrTarget}}', 'dev');

test('in a consumer worktree the gitignored render comes from the main checkout', () => {
  const sdlc = fixture({ files: { '.gitignore': 'tools/sdlc/\n.rulesync/roles.json\n' } });
  const { put, git, temp, env } = sdlc;
  git('switch', '-q', 'dev');
  for (const name of ['check.mjs', 'role.mjs', 'preflight.mjs']) {
    const source = join(root, 'tools/templates/consumer/tools/sdlc', name);
    put(`tools/sdlc/${name}`, readFileSync(source, 'utf8'));
  }
  put('.rulesync/roles.json', roles);
  const worktree = join(temp, 'worktree');
  git('worktree', 'add', '-q', '-b', 'feat', worktree, 'dev');
  const child = spawnSync(
    process.execPath,
    [join(sdlc.repo, 'tools/sdlc/check.mjs'), 'build', '--base', 'dev'],
    { cwd: worktree, encoding: 'utf8', env: env() },
  );
  assert.equal(child.status, 0, child.stdout + child.stderr);
  const report = JSON.parse(child.stdout);
  assert.equal(report.checks.find((entry) => entry.name === 'commitlint').skipped, true);
});

test('a precheck domain hit puts a file on a money path even when its name says nothing', () => {
  const sdlc = fixture({
    copy: [
      ['tools/templates/consumer/tools/sdlc', 'tools/sdlc'],
      ['tools/templates/consumer/tools/review-precheck.mjs', 'tools/review-precheck.mjs'],
    ],
    files: { '.rulesync/roles.json': roles },
  });
  sdlc.put('apps/api/src/thing.ts', 'export const next = (balance: number) => balance;\n');
  sdlc.commit('feat: thing');
  const { report } = sdlc.check(['build']);
  assert.deepEqual(report.moneyPaths, ['apps/api/src/thing.ts']);
});
