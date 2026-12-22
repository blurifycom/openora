import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  PATH_ROUTES,
  moduleDir,
  owningStandards,
  routingTable,
  scopedRules,
} from '../../.rulesync/hooks/_standards.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const hook = (name) => join(root, '.rulesync', 'hooks', name);
const outsideAnyRepo = realpathSync(mkdtempSync(join(tmpdir(), 'agent-hooks-')));
after(() => rmSync(outsideAnyRepo, { recursive: true, force: true }));

const runHook = (name, toolInput, env = {}) =>
  spawnSync('node', [hook(name)], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_PROJECT_DIR: root, ...env },
    input: JSON.stringify({ tool_input: toolInput, cwd: root }),
  });
const DENIED = 2;
const ALLOWED = 0;

test('every path route names a change the conventions table routes', () => {
  const table = routingTable(root);
  for (const route of PATH_ROUTES) {
    assert.ok(
      table.some((row) => row.change.includes(route.change)),
      `no conventions row mentions "${route.change}"`,
    );
  }
});

test('a path resolves to its owning standards, scoped rules and module', () => {
  assert.deepEqual(owningStandards(root, 'packages/core/src/wallet/service/wallet.service.ts'), [
    'docs/standards/functions.md',
    'docs/standards/money.md',
    'docs/modules/wallet.md',
  ]);
  assert.deepEqual(owningStandards(root, join(root, 'packages/testing/src/a.e2e.test.ts')), [
    'docs/standards/testing.md',
  ]);
  assert.deepEqual(owningStandards(root, 'package.json'), []);
  assert.deepEqual(
    scopedRules(root, 'packages/core/src/server/runtime/create-app.ts').find(
      ({ rule }) => rule === '.rulesync/rules/deployment-topology.md',
    ),
    {
      rule: '.rulesync/rules/deployment-topology.md',
      globs: ['packages/core/src/server/runtime/**'],
    },
  );
  assert.equal(
    scopedRules(root, 'packages/core/src/wallet/service/wallet.service.ts').some(
      ({ rule }) => rule === '.rulesync/rules/deployment-topology.md',
    ),
    false,
  );
  assert.equal(
    moduleDir(root, 'packages/core/src/wallet/service/wallet.service.ts'),
    'packages/core/src/wallet',
  );
  assert.equal(moduleDir(root, 'tools/lint/ratchet.ts'), null);
});

test('post-edit names the owning standard of the edited file', () => {
  const result = runHook('post-edit.mjs', { file_path: join(root, 'docs/standards/money.md') });
  assert.equal(result.status, ALLOWED);
  assert.equal(
    JSON.parse(result.stdout).hookSpecificOutput.additionalContext,
    'Owning standard for docs/standards/money.md: docs/standards/documentation.md.',
  );
  assert.equal(runHook('post-edit.mjs', { file_path: join(root, 'package.json') }).stdout, '');
});

test('guard-generated refuses an edit to a generated file', () => {
  for (const path of [
    'AGENTS.md',
    '.claude/skills/review/SKILL.md',
    '.agents/skills/review/SKILL.md',
    'docs/catalog.json',
    'packages/core/src/wallet/drizzle/migrations/0000_shallow_baron_zemo.sql',
    'packages/core/src/wallet/drizzle/migrations/meta/_journal.json',
  ]) {
    assert.equal(
      runHook('guard-generated.mjs', { file_path: join(root, path) }).status,
      DENIED,
      path,
    );
  }
  for (const path of [
    '.rulesync/rules/overview.md',
    'packages/core/src/wallet/schema/index.ts',
    'docs/standards/money.md',
    'packages/core/src/wallet/drizzle/migrations/9999_backfill_custom.sql',
  ]) {
    assert.equal(
      runHook('guard-generated.mjs', { file_path: join(root, path) }).status,
      ALLOWED,
      path,
    );
  }
});

test('guard-generated refuses a shell write to a generated file', () => {
  for (const command of [
    'echo x > AGENTS.md',
    'echo x >> docs/catalog.json',
    "sed -i '' 's/a/b/' .claude/agents/builder.md",
    'sed -i.bak -e s/a/b/ CLAUDE.md',
    'rg x | tee -a .agents/skills/a/SKILL.md',
    `cd ${root} && printf x 1> packages/core/src/wallet/drizzle/migrations/0000_shallow_baron_zemo.sql`,
    "sed -i 's|a|b|' AGENTS.md",
    "sed -i 's/a/b;s/c/d/' AGENTS.md",
    "sed -i -e 's|a|b|' AGENTS.md",
    'cp /tmp/x AGENTS.md',
    'mv -f tmp.json docs/catalog.json',
    'cd docs && echo x > catalog.json',
    "cd .claude/agents; sed -i '' 's/a/b/' builder.md",
    'cd packages && cd core/src/wallet && cp /tmp/x drizzle/migrations/meta/_journal.json',
    'cd "$CLAUDE_PROJECT_DIR" && sed -i s/a/b/ AGENTS.md',
    'cd ${CLAUDE_PROJECT_DIR} && echo x > AGENTS.md',
    'cd $UNSET_GUARD_TARGET && echo x > AGENTS.md',
    'cd ~nobody && echo x > AGENTS.md',
  ]) {
    assert.equal(runHook('guard-generated.mjs', { command }).status, DENIED, command);
  }
  for (const command of [
    'cat AGENTS.md',
    'pnpm gen:agents > /dev/null 2>&1',
    'sed -n 1,5p AGENTS.md',
    'echo x > .rulesync/rules/a.md',
    "cat > notes.md <<'EOF'\nwrite it > AGENTS.md\nEOF",
    "sed -i '' 's#See AGENTS.md > Dependency rules#See the standard#' .dependency-cruiser.cjs",
    "sed -i -e 's/CLAUDE.md/x/' docs/a.md",
    'echo "AGENTS.md > x" > notes.md',
    'cp AGENTS.md /tmp/agents-copy.md',
    "sed -i 's|AGENTS.md|x|' docs/a.md",
    'cd docs && echo x > AGENTS.md',
    `cd ${outsideAnyRepo} && echo x > AGENTS.md`,
  ]) {
    assert.equal(runHook('guard-generated.mjs', { command }).status, ALLOWED, command);
  }
});

test('guard-subagent no longer routes a prompt to docs just for naming AGENTS.md', () => {
  const route = (prompt) =>
    runHook('guard-subagent.mjs', { subagent_type: 'general-purpose', description: 'x', prompt });
  assert.equal(route('Read AGENTS.md and list the modules').status, ALLOWED);
  assert.equal(route('Fix the docs drift in the wallet guide').status, DENIED);
});

test('guard-vcs outside a repository still refuses a post, not a PR on a feature base', () => {
  const vcs = (command) =>
    spawnSync('node', [hook('guard-vcs.mjs')], {
      cwd: outsideAnyRepo,
      input: JSON.stringify({ tool_input: { command }, cwd: outsideAnyRepo }),
    }).status;
  assert.equal(vcs('gh pr create --base feat/a'), ALLOWED);
  assert.equal(vcs('gh pr comment 1 -b x'), DENIED);
  assert.equal(vcs('gh pr create --fill'), ALLOWED);
});
