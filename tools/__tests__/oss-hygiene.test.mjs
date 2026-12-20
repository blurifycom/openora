import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), '../lint/verify-oss-hygiene.ts');

const VENDOR = ['bet', 'feel'].join('');
const OTHER_VENDOR = ['fire', 'blocks'].join('');
const TICKET = ['B', 'F'].join('') + '-123';

const sha256 = (token) => createHash('sha256').update(token).digest('hex');

function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), 'oss-hygiene-'));
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  }
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['add', '-A'], { cwd: root });
  return root;
}

function run(files) {
  const root = fixture({ 'README.md': '# readme\n', ...files });
  const result = spawnSync('pnpm', ['exec', 'tsx', script, root], { encoding: 'utf8' });
  rmSync(root, { recursive: true, force: true });
  return { code: result.status, output: result.stdout + result.stderr };
}

test('passes on a clean workflow file', () => {
  const { code } = run({
    '.github/workflows/pipeline.yml': 'name: Pipeline\nconcurrency:\n  group: consumer-bump\n',
  });
  assert.equal(code, 0);
});

test('fails on a vendor name in a yml workflow', () => {
  const { code, output } = run({
    '.github/workflows/pipeline.yml': `concurrency:\n  group: ${VENDOR}-bump\n`,
  });
  assert.equal(code, 1);
  assert.match(output, /\.github\/workflows\/pipeline\.yml:2: client\/vendor name/);
});

test('fails on a ticket id in yaml, mjs, sh and an extensionless text file', () => {
  const { code, output } = run({
    'config/a.yaml': `ref: ${TICKET}\n`,
    'tools/b.mjs': `export const ref = '${TICKET}';\n`,
    'tools/c.sh': `echo ${TICKET}\n`,
    LICENSE_NOTES: `see ${TICKET}\n`,
  });
  assert.equal(code, 1);
  assert.match(output, /config\/a\.yaml:1: client ticket id/);
  assert.match(output, /tools\/b\.mjs:1: client ticket id/);
  assert.match(output, /tools\/c\.sh:1: client ticket id/);
  assert.match(output, /LICENSE_NOTES:1: client ticket id/);
});

test('fails on a ticket id in a file path', () => {
  const { code, output } = run({
    [`docs/${TICKET.toLowerCase()}-notes.txt`]: 'plain\n',
  });
  assert.equal(code, 1);
  assert.match(output, /in filename/);
});

test('skips binary files', () => {
  const { code } = run({
    'assets/logo.bin': Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(` ${TICKET} ${VENDOR}`)]),
  });
  assert.equal(code, 0);
});

test('keeps the vendor example exemption for adapter docs', () => {
  const { code } = run({ [`docs/adapters/${VENDOR}.md`]: `${VENDOR} sandbox\n` });
  assert.equal(code, 0);
});

test('matches a vendor name as a camel case token', () => {
  const { code, output } = run({
    'packages/x/src/client.ts': `import { ${OTHER_VENDOR}Adapter } from './a';\n`,
  });
  assert.equal(code, 1);
  assert.match(output, /client\.ts:1: client\/vendor name/);
});

test('matches a long vendor name glued to other letters in a lowercase word', () => {
  const { code, output } = run({
    'packages/x/src/glued.ts': `export const url = '${OTHER_VENDOR}api';\n`,
  });
  assert.equal(code, 1);
  assert.match(output, /glued\.ts:1: client\/vendor name/);
});

test('does not match a short fragment of a vendor name', () => {
  const { code } = run({
    'packages/x/src/short.ts': `export const word = 'feel';\n`,
  });
  assert.equal(code, 0);
});

test('stores the denylist as sha256 digests, not plaintext', () => {
  const source = readFileSync(script, 'utf8');
  for (const token of [VENDOR, OTHER_VENDOR, 'bf']) {
    assert.ok(source.includes(sha256(token)), `digest of ${token} is listed`);
    assert.ok(
      !new RegExp(`\\b${token}\\b`, 'i').test(source),
      `${token} is not written in plaintext`,
    );
  }
});
