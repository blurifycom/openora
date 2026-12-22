import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classify, globToRegExp, toMarkdown } from '../pr/classify.mjs';
import { MONEY_PATHS, SEALED_TOKEN_NAMES } from '../pr/risk-rules.mjs';

const script = join(dirname(fileURLToPath(import.meta.url)), '../pr/classify.mjs');
const CORE = 'packages/core/src';
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../..');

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
  assert.deepEqual(
    rulesFor(classify([file(`${CORE}/engagement/chat/__tests__/a.test.ts`)]), 'risk:low'),
    ['tests-only'],
  );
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
  assert.deepEqual(rulesFor(result, 'risk:sealed'), [
    'sealed-binding-call',
    'sealed-token-in-plugin',
  ]);
});

test('route and plugin changes trigger endpoints and trace, tools trigger sample output', () => {
  const result = classify([file(`${CORE}/casino/lobby/router/index.ts`), file('tools/gen/gen.ts')]);
  assert.deepEqual(headings(result), [
    '## Endpoints and permissions',
    '## Trace',
    '## Sample output',
  ]);
});

test('requiredSemver is major for a dropped column, minor for an added route or migration, else patch', () => {
  const dropped = classify([
    file(`${CORE}/wallet/drizzle/migrations/0070_accounts.sql`, {
      status: 'added',
      patch: '@@ -0,0 +1 @@\n+ALTER TABLE "wallet"."accounts" DROP COLUMN "legacy";',
    }),
  ]);
  assert.equal(dropped.requiredSemver.level, 'major');
  assert.ok(
    dropped.requiredSemver.reasons.some(
      (reason) => reason.rule === 'drop' && reason.level === 'major',
    ),
  );
  const additive = classify([
    file(`${CORE}/wallet/drizzle/migrations/0071_notes.sql`, {
      status: 'added',
      patch: '@@ -0,0 +1 @@\n+CREATE TABLE "wallet"."notes" ("id" text);',
    }),
    file(`${CORE}/wallet/contract/index.ts`),
  ]);
  assert.equal(additive.requiredSemver.level, 'minor');
  assert.deepEqual(
    additive.requiredSemver.reasons.map((reason) => reason.rule),
    ['migration', 'endpoints'],
  );
  const adapter = classify([file(`${CORE}/contracts/adapters/payment.ts`)]);
  assert.equal(adapter.requiredSemver.level, 'minor');
  assert.deepEqual(
    adapter.requiredSemver.reasons.map((reason) => reason.rule),
    ['adapter-port'],
  );
  const docsOnly = classify([file('docs/a.md')]);
  assert.deepEqual(docsOnly.requiredSemver, { level: 'patch', reasons: [] });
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
    'requiredSemver',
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
      `${CORE}/engagement/chat/room.service.ts`,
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
    assert.deepEqual(rulesFor(result, 'risk:money').sort(), [
      'money-paths',
      'money-sql-table',
      'money-wallet',
    ]);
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

test('the remote money port, the RNG port and a sealed token named in a plugin are sealed', () => {
  assert.ok(
    rulesFor(
      classify([file(`${CORE}/money-remote/service/remote-money-port.service.ts`)]),
      'risk:sealed',
    ).includes('sealed-implementation'),
  );
  const eligibility = classify([file(`${CORE}/pam/identity/service/eligibility/snapshot-of.ts`)]);
  assert.ok(rulesFor(eligibility, 'risk:sealed').includes('sealed-implementation'));
  assert.ok(rulesFor(eligibility, 'risk:compliance').includes('compliance-rg'));
  assert.ok(
    rulesFor(classify([file(`${CORE}/contracts/adapters/rng.ts`)]), 'risk:sealed').includes(
      'sealed-token-port',
    ),
  );
  const plugin = classify([
    file(`${CORE}/casino/lobby/plugin.ts`, {
      patch: '@@ -1 +1 @@\n+    ctx.provide(GAME_OUTCOME_AUTHORITY, outcomes);',
    }),
  ]);
  assert.deepEqual(rulesFor(plugin, 'risk:sealed'), ['sealed-token-in-plugin']);
  const unrelated = classify([
    file(`${CORE}/casino/lobby/plugin.ts`, {
      patch: '@@ -1 +1 @@\n+    ctx.provide(LOBBY_READER, reader);',
    }),
  ]);
  assert.deepEqual(rulesFor(unrelated, 'risk:sealed'), []);
});

test('the sealed token names match the SEALED_TOKENS registry', () => {
  const source = readFileSync(join(repoRoot, `${CORE}/compliance/sealed.ts`), 'utf8');
  const body = /export const SEALED_TOKENS\b[^=]*=\s*\[([\s\S]*?)\];/.exec(source)?.[1];
  assert.ok(body);
  const names = body.match(/[A-Z][A-Z0-9_]+/g);
  assert.deepEqual([...SEALED_TOKEN_NAMES].sort(), [...names].sort());
});

test('the money rule mirrors moneyPaths in the role map', () => {
  const roles = JSON.parse(readFileSync(join(repoRoot, '.rulesync/roles.json'), 'utf8'));
  assert.deepEqual(MONEY_PATHS, roles.moneyPaths);
});

test('wallet and gaming ports, the wallet-tx schema and the db outbox are money', () => {
  for (const path of [
    `${CORE}/contracts/adapters/wallet-commands.ts`,
    `${CORE}/contracts/adapters/wallet-reader.ts`,
    `${CORE}/contracts/adapters/gaming-commands.ts`,
    `${CORE}/contracts/schemas/wallet-tx.ts`,
    `${CORE}/server/db/outbox/relay.ts`,
    'apps/x/playerWithdrawals.ts',
  ]) {
    assert.ok(classify([file(path)]).labels.includes('risk:money'), path);
  }
  assert.ok(!classify([file('docs/standards/money.md')]).labels.includes('risk:money'));
});

test('risk:low only comes out when no other risk label applies', () => {
  const result = classify([file(`${CORE}/wallet/__tests__/a.test.ts`)]);
  assert.deepEqual(result.labels, ['risk:money']);
  assert.deepEqual(rulesFor(classify([file(`${CORE}/wallet/AGENTS.md`)]), 'risk:low'), []);
});

test('AGENTS.md and markdown under a hot module do not ask for Performance', () => {
  const result = classify([file(`${CORE}/wallet/AGENTS.md`), file(`${CORE}/wallet/notes.md`)]);
  assert.ok(!headings(result).includes('## Performance'));
  assert.ok(
    headings(classify([file(`${CORE}/wallet/service/x.service.ts`)])).includes('## Performance'),
  );
});

test('a change to the shared testing harness is shared risk, its own tests stay low', () => {
  assert.deepEqual(classify([file('packages/testing/src/boot.ts')]).labels, ['risk:shared']);
  assert.deepEqual(classify([file('packages/testing/src/__tests__/x.test.ts')]).labels, [
    'risk:low',
  ]);
});

test('the triage markdown names the head commit', () => {
  const output = run(['--markdown', '--head-sha', 'abc1234'], JSON.stringify([file('docs/a.md')]));
  assert.equal(output.status, 0, output.stderr);
  assert.match(output.stdout, /^Head: `abc1234`$/m);
  const failed = run(['--error', 'x', '--markdown', '--head-sha', 'abc1234']);
  assert.match(failed.stdout, /^Head: `abc1234`$/m);
});

test('the triage workflow passes the PR head commit to the markdown summary', () => {
  const workflow = readFileSync(join(repoRoot, '.github/workflows/pr-triage.yml'), 'utf8');
  assert.match(workflow, /HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
  assert.match(workflow, /classify --markdown --head-sha "\$HEAD_SHA"/);
});
