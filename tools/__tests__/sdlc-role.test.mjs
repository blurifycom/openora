import assert from 'node:assert/strict';
import { chmodSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fixture, root } from './sdlc-repo.mjs';

const sdlc = fixture({ copy: [['tools/sdlc'], ['.rulesync/roles.json']] });
const role = (args, env) => {
  const child = sdlc.run('tools/sdlc/role.mjs', [...args, '--base', 'dev'], env);
  return { ...child, picked: child.status === 0 ? JSON.parse(child.stdout) : undefined };
};
const codex = (body) => {
  writeFileSync(join(sdlc.bin, 'codex'), `#!/bin/sh\n${body}\n`);
  chmodSync(join(sdlc.bin, 'codex'), 0o755);
};

test('roles resolve per provider and the verifier is never the implementer model', () => {
  assert.equal(role(['implementer']).picked.model, 'claude-haiku-5-5');
  assert.equal(role(['verifier'], { SDLC_BILLING: 'api' }).picked.model, 'claude-sonnet-5-5');
  const openai = role(['verifier'], { SDLC_PROVIDER: 'openai', SDLC_BILLING: 'api' }).picked;
  assert.equal(openai.model, 'gpt-6.1-terra');
  assert.equal(openai.sameProvider, true);
  assert.deepEqual(openai.argv.slice(0, 4), ['codex', 'exec', '-m', 'gpt-6.1-terra']);
});

test('an alias never verifies a money build made on a full id of its own family', () => {
  const { providers } = JSON.parse(sdlc.read('.rulesync/roles.json'));
  providers.anthropic.models.mid = 'claude-opus-5-6';
  sdlc.put('.rulesync/roles.local.json', JSON.stringify({ providers }));
  const child = role(['verifier', '--money']);
  sdlc.put('.rulesync/roles.local.json', '{}');
  assert.equal(child.status, 2);
  assert.match(child.stderr, /no verifier model other than the implementer's/);
});

test('an unknown or disallowed provider exits 2 naming it, never a default model', () => {
  for (const [provider, message] of [
    ['mistral', /unknown provider "mistral"/],
    ['router', /"router" is not in allowedProviders/],
  ]) {
    const child = role(['implementer', '--provider', provider]);
    assert.equal(child.status, 2);
    assert.match(child.stderr, message);
    assert.equal(child.stdout, '');
  }
});

test('the other vendor verifies only once its hooks pass the preflight', () => {
  sdlc.put('.rulesync/roles.local.json', '{"verifier":{"otherProvider":"openai"}}');
  codex('exit 0');
  assert.equal(role(['verifier']).picked.provider, 'openai');
  codex('sleep 5');
  const stuck = role(['verifier'], { SDLC_PREFLIGHT_TIMEOUT_MS: '300' });
  assert.equal(stuck.picked.provider, 'anthropic');
  const preflight = sdlc.run('tools/sdlc/preflight.mjs', ['--runtime', 'codex'], {
    SDLC_PREFLIGHT_TIMEOUT_MS: '300',
  });
  assert.equal(preflight.status, 2);
  assert.match(preflight.stderr, /run \/hooks, trust/);
});

test('agent frontmatter carries the model its role names', async () => {
  const { loadConfig, renderAgentModels } = await import('../sdlc/role.mjs');
  const config = JSON.parse(readFileSync(join(root, '.rulesync/roles.json'), 'utf8'));
  assert.equal(typeof loadConfig, 'function');
  for (const file of readdirSync(join(root, '.rulesync/subagents'))) {
    const content = readFileSync(join(root, '.rulesync/subagents', file), 'utf8');
    assert.equal(content, renderAgentModels(content, file.replace('.md', ''), config), file);
  }
});
