import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const hook = fileURLToPath(new URL('../../.rulesync/hooks/guard-subagent.mjs', import.meta.url));

const spawnAgent = (prompt) =>
  spawnSync(process.execPath, [hook], {
    input: JSON.stringify({ tool_input: { subagent_type: 'general-purpose', prompt } }),
    encoding: 'utf8',
  }).status;

test('routes a generic agent to the roster', () => {
  assert.equal(spawnAgent('write an e2e test for the route'), 2);
});

test('lets the review and implementer briefs through', () => {
  assert.equal(
    spawnAgent('Follow docs/standards/skills/review.md, check the acceptance criteria'),
    0,
  );
  assert.equal(spawnAgent('Follow .rulesync/skills/deliver/implementer.md, a new module'), 0);
});
