import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fixture, root } from './sdlc-repo.mjs';

const HOOKS = ['.rulesync/hooks', 'tools/templates/consumer/__dot__rulesync/hooks'];
const DENIED = 2;

const gate = (hooks) =>
  fixture({
    copy: [['tools/sdlc'], ['.rulesync/roles.json'], [hooks, '.rulesync/hooks']],
    files: { '.claude/settings.json': '{"hooks":"guard-review.mjs"}' },
  });
const hook = (sdlc, name, payload, env) =>
  spawnSync(process.execPath, [join(sdlc.repo, '.rulesync/hooks', name)], {
    cwd: sdlc.repo,
    env: sdlc.env(env),
    input: JSON.stringify({ cwd: sdlc.repo, ...payload }),
    encoding: 'utf8',
  });

for (const hooks of HOOKS) {
  test(`guard-review runs the base copy of the check before a push (${hooks})`, () => {
    const sdlc = gate(hooks);
    const push = (path, record = {}, env) => {
      sdlc.reset();
      sdlc.put(path, `${Math.random()}\n`);
      const sha = sdlc.commit('feat: x');
      sdlc.put(
        '.claude/reviews/topic.json',
        JSON.stringify({ sha, verdict: 'GO', round: 1, ...record }),
      );
      return hook(sdlc, 'guard-review.mjs', { tool_input: { command: 'git push' } }, env);
    };
    assert.equal(push('a.md').status, 0);
    assert.match(push('.husky/pre-push').stderr, /locked path/);
    assert.equal(push('.husky/pre-push', {}, { SDLC_ALLOW_LOCKED: '1' }).status, 0);
    assert.match(push('tools/sdlc/check.mjs').stderr, /locked path/);
    assert.match(push('src/wallet/a.ts', { model: 'claude-haiku-5-5' }).stderr, /money verifier/);
    assert.equal(push('src/wallet/a.ts', { model: 'claude-opus-5-5' }).status, 0);
    const late = push('a.md', { round: 3 });
    assert.equal(late.status, DENIED);
    assert.match(late.stderr, /past 2 review rounds/);
  });
}

test('guards read Codex tool payloads', () => {
  const sdlc = gate('.rulesync/hooks');
  const patch = {
    tool_name: 'apply_patch',
    tool_input: { command: '*** Begin Patch\n*** Update File: AGENTS.md\n*** End Patch' },
  };
  assert.equal(hook(sdlc, 'guard-generated.mjs', patch).status, DENIED);
  const spawn = { tool_name: 'spawn_agent', tool_input: { message: 'write a playwright spec' } };
  assert.equal(hook(sdlc, 'guard-subagent.mjs', spawn).status, DENIED);
});

test('the consumer subagent guard reads a Codex brief and lets a skill brief through', () => {
  const sdlc = gate(HOOKS[1]);
  const spawn = (message) =>
    hook(sdlc, 'guard-subagent.mjs', { tool_name: 'spawn_agent', tool_input: { message } });
  assert.equal(spawn('write a playwright spec').status, DENIED);
  assert.equal(spawn('skills/deliver/implementer.md: write a playwright spec').status, 0);
});

test('every hook command finds its script from the repository root', () => {
  for (const path of HOOKS.map((dir) => join(dir, '..', 'hooks.json'))) {
    const content = readFileSync(join(root, path), 'utf8');
    assert.doesNotMatch(content, /CLAUDE_PROJECT_DIR/);
    assert.match(content, /git rev-parse --show-toplevel/);
    assert.match(content, /--git-common-dir\)\/\.\.\/\.rulesync\/hooks\/guard-review\.mjs/);
  }
});
