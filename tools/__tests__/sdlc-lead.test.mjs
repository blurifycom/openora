import assert from 'node:assert/strict';
import { chmodSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fixture, root } from './sdlc-repo.mjs';

const sdlc = fixture({ copy: [['tools/sdlc'], ['.rulesync/roles.json']] });
const role = (args, env) => sdlc.run('tools/sdlc/role.mjs', [...args, '--base', 'dev'], env);
const pick = (args, env) => JSON.parse(role(args, env).stdout);
const runtime = (name, body) => {
  writeFileSync(join(sdlc.bin, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(sdlc.bin, name), 0o755);
};
const read = (path) => readFileSync(join(root, path), 'utf8');

test('the lead resolves to the deep model at medium effort', () => {
  assert.deepEqual(
    [pick(['lead']), pick(['lead'], { SDLC_PROVIDER: 'openai' })].map(({ model, effort }) => [
      model,
      effort,
    ]),
    [
      ['claude-opus-5-5', 'medium'],
      ['gpt-6.2-sol', 'medium'],
    ],
  );
});

test('a money diff puts the implementer on mid, even on a budget downgrade', () => {
  assert.equal(pick(['implementer']).model, 'claude-haiku-5-5');
  for (const args of [
    ['implementer', '--money'],
    ['implementer', '--money', '--cheap'],
    ['escalation', '--money', '--cheap'],
  ]) {
    assert.equal(pick(args).model, 'claude-sonnet-5-5', args.join(' '));
  }
});

test('the money verifier is never the money implementer model', () => {
  assert.notEqual(pick(['verifier', '--money']).model, pick(['implementer', '--money']).model);
});

test('a config that moves money work off the mid tier is refused', () => {
  const original = read('.rulesync/roles.json');
  const config = JSON.parse(original);
  config.roles.implementer.money = 'deep';
  sdlc.put('.rulesync/roles.json', JSON.stringify(config));
  sdlc.commit('deep money');
  const child = sdlc.run('tools/sdlc/role.mjs', ['implementer', '--money', '--base', 'HEAD']);
  sdlc.put('.rulesync/roles.json', original);
  sdlc.commit('restore roles');
  assert.equal(child.status, 2, child.stdout);
});

test('money work resolves on every provider the config defines', () => {
  const config = JSON.parse(read('.rulesync/roles.json'));
  sdlc.put(
    '.rulesync/roles.local.json',
    JSON.stringify({ allowedProviders: Object.keys(config.providers) }),
  );
  for (const provider of Object.keys(config.providers)) {
    const [builder, verifier] = ['implementer', 'verifier'].map((name) =>
      pick([name, '--money', '--provider', provider]),
    );
    assert.notEqual(builder.model, verifier.model, provider);
  }
  rmSync(join(sdlc.repo, '.rulesync/roles.local.json'), { force: true });
});

test('a config without a money tier still builds money work on mid', () => {
  const original = read('.rulesync/roles.json');
  const config = JSON.parse(original);
  delete config.roles.implementer.money;
  sdlc.put('.rulesync/roles.json', JSON.stringify(config));
  sdlc.commit('no money tier');
  const child = sdlc.run('tools/sdlc/role.mjs', ['implementer', '--money', '--base', 'HEAD']);
  sdlc.put('.rulesync/roles.json', original);
  sdlc.commit('restore roles');
  assert.equal(JSON.parse(child.stdout).model, 'claude-sonnet-5-5', child.stderr);
});

test('the lead launch argv carries the model, effort and deliver prompt', () => {
  const claude = pick(['lead', 'ABC-1']).argv;
  assert.deepEqual(claude.slice(0, 2), ['claude', '-p']);
  assert.match(claude[2], /^\/deliver ABC-1\n/);
  assert.deepEqual(claude.slice(3), [
    '--model',
    'claude-opus-5-5',
    '--effort',
    'medium',
    '--output-format',
    'json',
  ]);
  const codex = pick(['lead', 'ABC-1'], { SDLC_PROVIDER: 'openai' }).argv;
  assert.deepEqual(codex.slice(0, 4), ['codex', 'exec', '-m', 'gpt-6.2-sol']);
  assert.ok(codex.includes('workspace-write'));
  assert.match(codex.at(-1), /^deliver ABC-1\n/);
});

test('the lead exit code says plan approval, blocked, opened or failed', () => {
  for (const [body, status, outcome] of [
    [`echo '{"result":"OUTCOME: pr-opened https://example.test/1"}'`, 0, 'pr-opened'],
    [`echo '{"result":"waiting\\\\nOUTCOME: plan-approval"}'`, 3, 'plan-approval'],
    [`echo '{"result":"OUTCOME: blocked"}'`, 4, 'blocked'],
    [`echo '{"result":"all done"}'`, 2, 'failed'],
    [`echo '{"result":"OUTCOME: pr-opened"}'`, 2, 'failed'],
    [`echo '{"result":"OUTCOME: pr-opened <url>"}'`, 2, 'failed'],
    [`echo '{"result":"OUTCOME: blocked"}'; exit 1`, 2, 'failed'],
  ]) {
    runtime('claude', body);
    const child = role(['lead', 'ABC-1', '--run']);
    assert.equal(child.status, status, child.stderr);
    assert.equal(JSON.parse(child.stdout).outcome, outcome);
  }
});

test('a ticket cannot carry flags, and only arguments after -- reach the runtime', () => {
  assert.equal(role(['lead', 'ABC-1 --no-plan-approval']).status, 2);
  assert.equal(role(['lead', 'ABC-1', 'DEF-2']).status, 2);
  const passed = sdlc.run('tools/sdlc/role.mjs', [
    'lead',
    'ABC-1',
    '--base',
    'dev',
    '--',
    '--permission-mode',
    'auto',
  ]);
  assert.deepEqual(JSON.parse(passed.stdout).argv.slice(-2), ['--permission-mode', 'auto']);
});

test('a codex lead does not start before its hooks pass the preflight', () => {
  runtime('codex', 'sleep 5');
  const child = role(['lead', 'ABC-1', '--run'], {
    SDLC_PROVIDER: 'openai',
    SDLC_PREFLIGHT_TIMEOUT_MS: '300',
  });
  assert.equal(child.status, 2);
  assert.match(child.stderr, /run \/hooks, trust/);
});

test('the reporter writes the PR text, never the lead, in both trees', () => {
  for (const [doc, agent] of [
    ['docs/standards/skills/delivery.md', '.rulesync/subagents/reporter.md'],
    [
      'tools/templates/consumer/__dot__rulesync/skills/deliver/SKILL.md.tpl',
      'tools/templates/consumer/__dot__rulesync/subagents/reporter.md.tpl',
    ],
  ]) {
    assert.match(read(doc), /`reporter` does steps .* none of that text/);
    assert.match(read(agent), /model: (claude-)?haiku/);
  }
});
