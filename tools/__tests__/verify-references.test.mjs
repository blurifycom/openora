import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), '../lint/verify-references.ts');

function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), 'verify-references-'));

  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  }

  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['add', '-A'], { cwd: root });

  return root;
}

function run(files) {
  const root = fixture({
    'package.json': JSON.stringify({ scripts: { verify: 'true' } }),
    '.rulesync/subagents/builder.md': '# builder\n',
    'docs/adr/0001-first.md': '# ADR-0001\n',
    ...files,
  });

  const result = spawnSync('pnpm', ['exec', 'tsx', script, root], { encoding: 'utf8' });
  rmSync(root, { recursive: true, force: true });

  return { code: result.status, output: result.stdout + result.stderr };
}

test('passes when every pointer resolves', () => {
  const { code } = run({
    '.rulesync/skills/review/SKILL.md':
      '---\nname: review\ndescription: x\n---\n\n[doc](../../subagents/builder.md)\n',
  });
  assert.equal(code, 0);
});

test('flags a markdown link whose target is gone', () => {
  const { code, output } = run({
    'docs/guides/a.md': '[gone](./nope.md)\n',
  });
  assert.equal(code, 1);
  assert.match(output, /link target does not exist: \.\/nope\.md/);
});

test('flags an anchor that matches no heading', () => {
  const { code, output } = run({
    'docs/guides/a.md': '[bad anchor](../adr/0001-first.md#no-such-heading)\n',
  });
  assert.equal(code, 1);
  assert.match(output, /link anchor not found/);
});

test('accepts an anchor that matches a heading', () => {
  const { code } = run({
    'docs/guides/a.md': '[good anchor](../adr/0001-first.md#adr-0001)\n',
  });
  assert.equal(code, 0);
});

test('flags a backticked repo path that does not exist', () => {
  const { code, output } = run({
    '.rulesync/rules/a.md': 'Compose it in `tools/build-contract.ts` first.\n',
  });
  assert.equal(code, 1);
  assert.match(output, /path does not exist: tools\/build-contract\.ts/);
});

test('flags a pnpm script that is not in package.json', () => {
  const { code, output } = run({
    '.rulesync/commands/a.md': 'Run `pnpm check:nothing` before pushing.\n',
  });
  assert.equal(code, 1);
  assert.match(output, /pnpm script does not exist: pnpm check:nothing/);
});

test('accepts a pnpm script that is in package.json', () => {
  const { code } = run({ '.rulesync/commands/a.md': 'Run `pnpm verify`.\n' });
  assert.equal(code, 0);
});

test('flags a skill whose name does not match its directory', () => {
  const { code, output } = run({
    '.rulesync/skills/review/SKILL.md': '---\nname: reviewer\ndescription: x\n---\n',
  });
  assert.equal(code, 1);
  assert.match(output, /does not match directory/);
});

test('flags two ADRs sharing a number', () => {
  const { code, output } = run({
    'docs/adr/0001-second.md': '# ADR-0001\n',
  });
  assert.equal(code, 1);
  assert.match(output, /ADR number 0001 is used by 2 files/);
});

test('flags a roster entry with no subagent file', () => {
  const { code, output } = run({
    '.rulesync/rules/overview.md': '## The roster\n\nDelegate to `ghost` (does not exist).\n',
  });
  assert.equal(code, 1);
  assert.match(output, /roster names an agent with no subagent file: ghost/);
});

test('ignores links to the published docs site', () => {
  const { code } = run({ 'docs/platform/a.md': '[api](/docs/api)\n' });
  assert.equal(code, 0);
});

const ossDev = {
  'apps/mcp-server-dev/src/main.ts':
    "server.registerTool(\n  'list-routes',\n  {},\n);\nregisterImpact(server, { root });\n",
  'packages/mcp/src/tools.ts':
    "export function registerImpact(server) {\n  server.registerTool('impact', {});\n}\nexport function registerUnused(server) {\n  server.registerTool('unused-tool', {});\n}\n",
};

test('accepts oss-dev tools registered locally or through a shared register function', () => {
  const { code } = run({
    ...ossDev,
    '.rulesync/rules/a.md': 'Use the `oss-dev` MCP tools (`list-routes`, `impact`).\n',
  });
  assert.equal(code, 0);
});

test('flags an oss-dev tool name that no server registers', () => {
  const { code, output } = run({
    ...ossDev,
    '.rulesync/rules/a.md': 'Use the `oss-dev` MCP tools (`list-routes`, `get-config-schema`).\n',
  });
  assert.equal(code, 1);
  assert.match(output, /oss-dev MCP tool is not registered .*: get-config-schema/);
});

test('flags a shared tool the oss-dev server never registers', () => {
  const { code, output } = run({
    ...ossDev,
    '.rulesync/subagents/docs.md': 'tools:\n  - mcp__oss-dev__unused-tool\n',
  });
  assert.equal(code, 1);
  assert.match(output, /not registered .*: unused-tool/);
});

const generatorConfig = {
  'package.json': JSON.stringify({ scripts: { verify: 'true', gen: 'turbo gen' } }),
  'packages/core/generators/src/config.ts':
    "plop.setGenerator('module', {});\nplop.setGenerator('route', {});\n",
};

test('accepts generator names that the generator config declares', () => {
  const { code } = run({
    ...generatorConfig,
    '.rulesync/rules/a.md': 'Run `pnpm gen module|route`.\n',
  });
  assert.equal(code, 0);
});

test('flags a generator name the generator config does not declare', () => {
  const { code, output } = run({
    ...generatorConfig,
    '.rulesync/rules/a.md': 'Run `pnpm gen module|seed`.\n',
  });
  assert.equal(code, 1);
  assert.match(output, /generator does not exist .*: pnpm gen seed/);
});

test('flags a fenced code block in a doc', () => {
  const { code, output } = run({
    'docs/guides/a.md': '# A\n\n```ts\nconst a = 1;\n```\n',
  });
  assert.equal(code, 1);
  assert.match(output, /docs\/guides\/a\.md:3: fenced code block in a doc/);
});

test('flags a fenced code block in a rulesync source', () => {
  const { code, output } = run({
    '.rulesync/commands/a.md': 'Run it:\n\n```\nnode x\n```\n',
  });
  assert.equal(code, 1);
  assert.match(output, /fenced code block in a doc/);
});

test('allows a mermaid diagram and a fenced block in an ADR', () => {
  const { code } = run({
    'docs/guides/a.md': '```mermaid\nflowchart LR\n  a --> b\n```\n',
    'docs/adr/0002-second.md': '# ADR-0002\n\n```ts\nconst a = 1;\n```\n',
  });
  assert.equal(code, 0);
});

test('accepts a cited heading that exists', () => {
  const { code } = run({
    'docs/standards/a.md': '# A\n\n## Cross-module communication (lint-enforced)\n',
    '.dependency-cruiser.cjs':
      "module.exports = { comment: 'See docs/standards/a.md > Cross-module communication (lint-enforced) and ADR-0021.' };\n",
  });
  assert.equal(code, 0);
});

test('flags a cited heading that is gone', () => {
  const { code, output } = run({
    'docs/standards/a.md': '# A\n\n## Boundaries\n',
    '.dependency-cruiser.cjs':
      "module.exports = { comment: 'See docs/standards/a.md > Dependency rules.' };\n",
  });
  assert.equal(code, 1);
  assert.match(
    output,
    /\.dependency-cruiser\.cjs:1: cited heading not found in docs\/standards\/a\.md/,
  );
});

test('flags a cited heading in a file that does not exist', () => {
  const { code, output } = run({
    'docs/guides/a.md': 'See `AGENTS.md` > Dependency rules.\n',
  });
  assert.equal(code, 1);
  assert.match(output, /cited file does not exist: AGENTS\.md/);
});

test('flags a backticked repo path under apps/ and .github/ that does not exist', () => {
  const { code, output } = run({
    '.github/pull_request_template.md': 'Ran `apps/api/src/main.ts` locally.\n',
  });
  assert.equal(code, 1);
  assert.match(
    output,
    /\.github\/pull_request_template\.md:1: path does not exist: apps\/api\/src\/main\.ts/,
  );
});

test('flags a workflow step running a pnpm script that does not exist', () => {
  const { code, output } = run({
    '.github/workflows/ci.yml':
      'jobs:\n  a:\n    steps:\n      - run: pnpm verify\n      - run: |\n          pnpm check:gone\n          pnpm -F x build\n',
  });
  assert.equal(code, 1);
  assert.match(output, /ci\.yml:6: pnpm script does not exist: pnpm check:gone/);
  assert.doesNotMatch(output, /pnpm verify|pnpm build/);
});

test('a skill supporting file needs no frontmatter', () => {
  const { code } = run({
    '.rulesync/skills/review/SKILL.md': '---\nname: review\ndescription: x\n---\n',
    '.rulesync/skills/review/lenses/a.md': '# lens\n',
  });
  assert.equal(code, 0);
});

const lintConfig = {
  '.oxlintrc.json': JSON.stringify({ rules: { 'oss-boundaries/no-x': 'error' } }),
};
const TEMPLATE = 'packages/core/generators/src/templates/module/schema.hbs';

test('accepts a cited lint rule that a config enables', () => {
  const { code, output } = run({
    ...lintConfig,
    [TEMPLATE]: '- never x (lint: no-x)\n',
    'docs/standards/a.md': 'never x (lint: `oss-boundaries/no-x`)\n',
  });
  assert.equal(code, 0, output);
});

test('flags a cited lint rule that no config enables', () => {
  const { code, output } = run({
    ...lintConfig,
    [TEMPLATE]: '- never y (lint: no-y)\n',
    'tools/lint/messages.mjs': "export const hint = 'see oss-boundaries/no-z';\n",
  });
  assert.equal(code, 1);
  assert.match(output, /schema\.hbs:1: lint rule does not exist or is not enabled: no-y/);
  assert.match(output, /messages\.mjs:1: .*oss-boundaries\/no-z/);
});

test('asks to delete the exemption of a template rule that is gone', () => {
  const { code, output } = run({
    ...lintConfig,
    'packages/core/generators/src/templates/module/router.hbs': 'plain\n',
  });
  assert.equal(code, 1);
  assert.match(output, /require-admin-guard is resolved; delete it from UNBUILT_LINT_RULES/);
});
