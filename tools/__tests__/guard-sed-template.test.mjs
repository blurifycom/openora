import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const guard = fileURLToPath(
  new URL('../templates/consumer/__dot__rulesync/hooks/guard-sed.mjs', import.meta.url),
);
const root = mkdtempSync(join(tmpdir(), 'guard-sed-'));
after(() => rmSync(root, { recursive: true, force: true }));

const fakeSed = (name, exitCode) => {
  const dir = join(root, name);
  const file = join(dir, 'sed');
  mkdirSync(dir);
  writeFileSync(file, `#!/bin/sh\nexit ${exitCode}\n`);
  chmodSync(file, 0o755);
  return dir;
};
const bsd = fakeSed('bsd', 1);
const gnu = fakeSed('gnu', 0);

const run = (command, dir = bsd) =>
  spawnSync(process.execPath, [guard], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }),
    env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}` },
    encoding: 'utf8',
  });

test('BSD sed: -i without a suffix is denied, in every call shape', () => {
  for (const command of [
    "sed -i 's/a/b/' file.txt",
    "sed -Ei 's/a/b/' file.txt",
    "sed -i -e 's/a/b/' file.txt",
    "cd app && sed -i 's/a/b/' file.txt",
    "find . -name '*.ts' -exec sed -i 's/a/b/' {} +",
    "git ls-files | xargs -0 sed -i 's/a/b/'",
    "FOO=1 sed -i 's/a/b/' file.txt",
    "sed -i'' -e 's/a/b/' file.txt",
    'sed -i"" s/a/b/ file.txt',
    "sed -I 's/a/b/' file.txt",
    "timeout 5 sed -i 's/a/b/' file.txt",
    "sudo -u me nice sed -i 's/a/b/' file.txt",
    "xargs -n 1 sed -i 's/a/b/'",
    "if sed -i 's/a/b/' file.txt; then :; fi",
    "(sed -i 's/a/b/' file.txt)",
    "x=$(sed -i 's/a/b/' file.txt)",
  ]) {
    const result = run(command);
    assert.equal(result.status, 2, command);
    assert.match(result.stderr, /sed -i ''/);
  }
});

test('BSD sed: -i with a suffix, and sed without -i, pass', () => {
  for (const command of [
    "sed -i '' 's/a/b/' file.txt",
    "sed -i.bak 's/a/b/' file.txt",
    "sed -i .bak 's/a/b/' file.txt",
    "sed -n 's/a/b/p' file.txt",
    "sed -e 's/-i/x/' file.txt",
    'git commit -m "sed -i is blocked on macOS"',
    'rg sed -i src',
    'echo done',
  ]) {
    assert.equal(run(command).status, 0, command);
  }
});

test('GNU sed: -i without a suffix passes', () => {
  assert.equal(run("sed -i 's/a/b/' file.txt", gnu).status, 0);
});

test('the sed the command names is the one probed, not the first on PATH', () => {
  assert.equal(run(`${gnu}/sed -i 's/a/b/' file.txt`, bsd).status, 0);
  assert.equal(run(`${bsd}/sed -i 's/a/b/' file.txt`, gnu).status, 2);
});

test('no sed on PATH passes', () => {
  const result = spawnSync(process.execPath, [guard], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: "sed -i 's/a/b/' f" } }),
    env: { PATH: dirname(process.execPath) },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0);
});
