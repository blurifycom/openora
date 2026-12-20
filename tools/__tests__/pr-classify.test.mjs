import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classify, globToRegExp, toMarkdown } from '../pr/classify.mjs';

const script = join(dirname(fileURLToPath(import.meta.url)), '../pr/classify.mjs');
const CORE = 'packages/core/src';

const file = (filename, extra = {}) => ({ filename, status: 'modified', ...extra });
const rulesFor = (result, label) =>
  result.risk.filter((entry) => entry.label === label).map((entry) => entry.rule);
const headings = (result) => result.sections.map((section) => section.heading);

function run(args, input) {
  const dir = mkdtempSync(join(tmpdir(), 'pr-classify-'));
  try {
    const finalArgs = [...args];
    if (input !== undefined) {
      writeFileSync(join(dir, 'files.json'), input);
      finalArgs.push('--files', join(dir, 'files.json'));
    }
    return spawnSync(process.execPath, [script, ...finalArgs], { encoding: 'utf8' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('glob braces, single and double stars match the intended paths only', () => {
  assert.ok(globToRegExp('docs/**').test('docs/a/b.md'));
  assert.ok(globToRegExp('**/*.md').test('README.md'));
  assert.ok(
    globToRegExp(`${CORE}/**/*{payment,payout}*`).test(`${CORE}/wallet/adapters/payment.ts`),
  );
  assert.ok(!globToRegExp('packages/*/bin/**').test('packages/core/src/bin/x.ts'));
});

test('a rename counts both the old and the new path', () => {
  const result = classify([
    file(`${CORE}/engagement/chat/service/room.service.ts`, {
      status: 'renamed',
      previous_filename: `${CORE}/compliance/service/room.service.ts`,
    }),
  ]);
  assert.deepEqual(rulesFor(result, 'risk:compliance'), ['compliance-module']);
  assert.deepEqual(rulesFor(result, 'untriaged'), ['unmatched-core-path']);
  assert.deepEqual(result.untriaged, [`${CORE}/engagement/chat/service/room.service.ts`]);
});

test('a deleted file is still classified by its path', () => {
  const result = classify([file(`${CORE}/server/auth/admin-guard.ts`, { status: 'removed' })]);
  assert.deepEqual(result.labels, ['risk:auth']);
});

test('several risk labels come out of one change', () => {
  const result = classify([
    file(`${CORE}/wallet/service/swap.service.ts`),
    file(`${CORE}/compliance/service/kyc.service.ts`),
    file(`${CORE}/server/kernel/event-bus.ts`),
    file(`${CORE}/compliance/sealed.ts`),
  ]);
  assert.deepEqual(result.labels, ['risk:money', 'risk:compliance', 'risk:sealed', 'risk:shared']);
  assert.ok(headings(result).includes('## Risk'));
});

test('an unmatched core path gives untriaged and never risk:low', () => {
  const result = classify([file(`${CORE}/engagement/chat/service/x.ts`), file('docs/guide.md')]);
  assert.ok(result.labels.includes('untriaged'));
  assert.ok(!result.labels.includes('risk:low'));
});

test('a change outside core that no rule covers is untriaged, not low', () => {
  const result = classify([file('apps/mcp-server-dev/src/index.ts')]);
  assert.deepEqual(rulesFor(result, 'untriaged'), ['no-risk-rule']);
});

test('docs only, tests only and lockfile only give risk:low with the kind as the rule', () => {
  assert.deepEqual(classify([file('docs/a.md'), file('README.md')]).risk, [
    { label: 'risk:low', rule: 'docs-only', files: ['README.md', 'docs/a.md'] },
  ]);
  assert.deepEqual(rulesFor(classify([file(`${CORE}/wallet/__tests__/a.test.ts`)]), 'risk:low'), [
    'tests-only',
  ]);
  assert.deepEqual(rulesFor(classify([file('pnpm-lock.yaml')]), 'risk:low'), ['deps-only']);
  assert.deepEqual(classify([file('.rulesync/rules/conventions.md')]).labels, ['untriaged']);
});

test('input errors give untriaged: empty list, short list, API cap', () => {
  assert.deepEqual(classify([]).labels, ['untriaged']);
  const short = classify([file('docs/a.md')], { expectedCount: 2 });
  assert.deepEqual(short.labels, ['untriaged']);
  const capped = classify(Array.from({ length: 3000 }, (_, index) => file(`docs/${index}.md`)));
  assert.deepEqual(capped.labels, ['untriaged']);
});

test('migration SQL naming a ledger, balance or transaction table is money in any module', () => {
  const result = classify([
    file(`${CORE}/pam/tag/drizzle/migrations/0009_x.sql`, {
      status: 'added',
      patch: '@@ -0,0 +1 @@\n+ALTER TABLE "wallet_balance" ADD COLUMN "tag" text;',
    }),
  ]);
  assert.deepEqual(rulesFor(result, 'risk:money'), ['money-sql-table']);
  const plain = classify([
    file(`${CORE}/pam/tag/drizzle/migrations/0009_x.sql`, {
      status: 'added',
      patch: '@@ -0,0 +1 @@\n+ALTER TABLE "tag" ADD COLUMN "note" text;',
    }),
  ]);
  assert.deepEqual(rulesFor(plain, 'risk:money'), []);
});

test('a migration adds the migration label, section and dangerous label when flagged', () => {
  const result = classify([
    file(`${CORE}/wallet/drizzle/migrations/0060_x.sql`, {
      status: 'added',
      patch: '@@ -0,0 +1 @@\n+CREATE INDEX "w_idx" ON "wallet" ("user_id");',
    }),
  ]);
  assert.ok(result.labels.includes('migration'));
  assert.ok(result.labels.includes('migration:dangerous'));
  assert.ok(headings(result).includes('## Migration'));
  assert.equal(result.migrations[0].flags[0].rule, 'index-not-concurrent');
  assert.match(toMarkdown(result), /\| `index-not-concurrent` \| Index built without CONCURRENTLY/);
  const missingPatch = classify([
    file(`${CORE}/wallet/drizzle/migrations/0061_x.sql`, { status: 'added' }),
  ]);
  assert.equal(missingPatch.migrations[0].flags[0].rule, 'unparseable');
});

test('a value added to a status enum triggers the state machine section', () => {
  const result = classify([
    file(`${CORE}/wallet/schema/index.ts`, {
      patch:
        "@@ -10,2 +10,3 @@ export const withdrawalStatus = pgEnum('withdrawal_status', [\n   'pending',\n+  'held',\n   'paid',",
    }),
  ]);
  assert.ok(headings(result).includes('## State machine'));
  const other = classify([
    file(`${CORE}/wallet/schema/index.ts`, {
      patch: "@@ -10,2 +10,3 @@ export const assetKind = pgEnum('asset_kind', [\n+  'nft',",
    }),
  ]);
  assert.ok(!headings(other).includes('## State machine'));
});

test('a removed export subpath triggers the breaking section and label', () => {
  const result = classify([
    file('packages/core/package.json', {
      patch: '@@ -40,1 +40,0 @@\n-    "./legacy": "./dist/legacy.js",',
    }),
  ]);
  assert.ok(headings(result).includes('## Breaking change'));
  assert.ok(result.labels.includes('breaking'));
});

test('a sealed binding call in any core file is sealed risk', () => {
  const result = classify([
    file(`${CORE}/casino/lobby/plugin.ts`, {
      patch: '@@ -1 +1 @@\n+    ctx.provideSealed(RG_LIMITS, x);',
    }),
  ]);
  assert.deepEqual(rulesFor(result, 'risk:sealed'), ['sealed-binding-call']);
});

test('route and plugin changes trigger endpoints and trace, tools trigger sample output', () => {
  const result = classify([file(`${CORE}/casino/lobby/router/index.ts`), file('tools/gen/gen.ts')]);
  assert.deepEqual(headings(result), [
    '## Endpoints and permissions',
    '## Trace',
    '## Sample output',
  ]);
});

test('CLI reads paginated API pages and prints the JSON contract', () => {
  const pages = JSON.stringify([[file('docs/a.md')], [file(`${CORE}/wallet/plugin.ts`)]]);
  const output = run([], pages);
  assert.equal(output.status, 0);
  const result = JSON.parse(output.stdout);
  assert.deepEqual(Object.keys(result), [
    'version',
    'labels',
    'risk',
    'sections',
    'always',
    'migrations',
    'untriaged',
  ]);
  assert.ok(result.labels.includes('risk:money'));
});

test('CLI bad input exits 2 and still prints an untriaged result', () => {
  const output = run([], '{not json');
  assert.equal(output.status, 2);
  assert.deepEqual(JSON.parse(output.stdout).labels, ['untriaged']);
  const missing = run([]);
  assert.equal(missing.status, 2);
  assert.deepEqual(JSON.parse(missing.stdout).labels, ['untriaged']);
});

test('CLI --error reports untriaged with the reason in markdown', () => {
  const output = run(['--error', 'GitHub API request failed', '--markdown']);
  assert.equal(output.status, 0);
  assert.match(output.stdout, /`untriaged` \| `input-error` \| `GitHub API request failed`/);
});

test('markdown keeps file names inside code spans', () => {
  const markdown = toMarkdown(classify([file('docs/@team `x`|y.md')]));
  assert.match(markdown, /`docs\/@team  x \\\|y\.md`/);
});

test('CLI git mode reads renames, deletes and migration content at head', () => {
  const root = mkdtempSync(join(tmpdir(), 'pr-classify-git-'));
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], {
      cwd: root,
      encoding: 'utf8',
    });
  const write = (path, contents) => {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  };
  try {
    git('init', '-q', '-b', 'main');
    write(`${CORE}/compliance/service/limits.service.ts`, 'export const a = 1;\n'.repeat(20));
    write(`${CORE}/server/auth/permissions.ts`, 'export const b = 2;\n');
    git('add', '-A');
    git('commit', '-qm', 'base');
    mkdirSync(join(root, CORE, 'engagement/chat'), { recursive: true });
    git(
      'mv',
      `${CORE}/compliance/service/limits.service.ts`,
      `${CORE}/engagement/chat/limits.service.ts`,
    );
    git('rm', '-q', `${CORE}/server/auth/permissions.ts`);
    write(
      `${CORE}/wallet/drizzle/migrations/0001_x.sql`,
      'ALTER TABLE "wallet_transaction" DROP COLUMN "memo";\n',
    );
    git('add', '-A');
    git('commit', '-qm', 'head');
    const output = spawnSync(process.execPath, [script, '--base', 'HEAD~1', '--head', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
    });
    assert.equal(output.status, 0, output.stderr);
    const result = JSON.parse(output.stdout);
    assert.ok(result.labels.includes('risk:compliance'));
    assert.ok(result.labels.includes('risk:auth'));
    assert.ok(result.labels.includes('untriaged'));
    assert.deepEqual(rulesFor(result, 'risk:money').sort(), ['money-sql-table', 'money-wallet']);
    assert.deepEqual(result.migrations, [
      {
        file: `${CORE}/wallet/drizzle/migrations/0001_x.sql`,
        flags: [
          {
            rule: 'drop',
            line: 1,
            statement: 'ALTER TABLE "wallet_transaction" DROP COLUMN "memo"',
          },
        ],
      },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
