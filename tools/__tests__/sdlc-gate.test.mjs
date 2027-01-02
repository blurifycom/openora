import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fixture, root } from './sdlc-repo.mjs';

const HOOKS = ['.rulesync/hooks', 'tools/templates/consumer/__dot__rulesync/hooks'];
const DENIED = 2;
const GUARD = {
  '.rulesync/hooks': 'guard-vcs.mjs',
  'tools/templates/consumer/__dot__rulesync/hooks': 'guard-review.mjs',
};
const guarded = (hooks, sdlc) => Object.assign(sdlc, { guard: GUARD[hooks] });

const gate = (hooks) =>
  guarded(
    hooks,
    fixture({
      copy: [['tools/sdlc'], ['.rulesync/roles.json'], [hooks, '.rulesync/hooks']],
      files: { '.claude/settings.json': `{"hooks":"${GUARD[hooks]}"}` },
    }),
  );
const SDLC_SCRIPTS = ['check.mjs', 'role.mjs', 'preflight.mjs'];
const settings = (hooks) => `{"hooks":"${GUARD[hooks]}"}`;
const tracked = (path) => readFileSync(join(root, path), 'utf8');
const oldFork = (hooks) => {
  const olderRoles = { ...JSON.parse(tracked('.rulesync/roles.json')), locked: [] };
  const sdlc = guarded(
    hooks,
    fixture({
      copy: [[hooks, '.rulesync/hooks']],
      files: {
        '.claude/settings.json': settings(hooks),
        '.rulesync/roles.json': JSON.stringify(olderRoles),
      },
    }),
  );
  sdlc.git('switch', '-q', 'dev');
  for (const name of SDLC_SCRIPTS) {
    sdlc.put(`tools/sdlc/${name}`, tracked(`tools/sdlc/${name}`));
  }
  sdlc.put('.rulesync/roles.json', tracked('.rulesync/roles.json'));
  sdlc.commit('chore: add the sdlc check');
  sdlc.git('update-ref', 'refs/remotes/origin/dev', 'HEAD');
  sdlc.git('switch', '-q', 'topic');
  return sdlc;
};
const approve = (sdlc, path) => {
  sdlc.put(path, `${Math.random()}\n`);
  const sha = sdlc.commit('feat: x');
  sdlc.put(
    '.claude/reviews/topic.json',
    JSON.stringify({ sha, verdict: 'GO', round: 1, base: 'dev' }),
  );
};
const hook = (sdlc, name, payload, env) =>
  spawnSync(process.execPath, [join(sdlc.repo, '.rulesync/hooks', name)], {
    cwd: sdlc.repo,
    env: sdlc.env(env),
    input: JSON.stringify({ cwd: sdlc.repo, ...payload }),
    encoding: 'utf8',
  });

for (const hooks of HOOKS) {
  test(`the push guard runs the base copy of the check before a push (${hooks})`, () => {
    const sdlc = gate(hooks);
    const push = (path, record = {}, env) => {
      sdlc.reset();
      sdlc.put(path, `${Math.random()}\n`);
      const sha = sdlc.commit('feat: x');
      sdlc.put(
        '.claude/reviews/topic.json',
        JSON.stringify({ sha, verdict: 'GO', round: 1, base: 'dev', ...record }),
      );
      return hook(sdlc, sdlc.guard, { tool_input: { command: 'git push' } }, env);
    };
    assert.equal(push('a.md').status, 0);
    assert.match(push('.husky/pre-push').stderr, /locked path/);
    assert.equal(push('.husky/pre-push', {}, { SDLC_ALLOW_LOCKED: '1' }).status, 0);
    assert.equal(push('tools/sdlc/check.mjs').status, 0);
    assert.match(push('src/wallet/a.ts', { model: 'claude-haiku-5-5' }).stderr, /money verifier/);
    assert.match(push('src/wallet/a.ts', { model: 'opus' }).stderr, /money verifier/);
    for (const model of ['claude-opus-5-5', 'claude-opus-5-6']) {
      assert.equal(push('src/wallet/a.ts', { model }).status, 0, model);
    }
    const late = push('a.md', { round: 3 });
    if (hooks === HOOKS[0]) {
      assert.equal(late.status, 0);
      assert.equal(push('a.md', { verdict: 'NO-GO' }).status, 0);
    } else {
      assert.equal(late.status, DENIED);
      assert.match(late.stderr, /past 2 review rounds/);
    }
  });
}

for (const hooks of HOOKS) {
  test(`the push guard checks a branch forked before the check landed against the base tip (${hooks})`, () => {
    const sdlc = oldFork(hooks);
    approve(sdlc, '.husky/pre-push');
    const pushed = hook(sdlc, sdlc.guard, { tool_input: { command: 'git push' } });
    assert.equal(pushed.status, DENIED);
    assert.match(pushed.stderr, /\.husky\/pre-push: locked path/);
  });
}

const withoutBase = () => {
  const roles = JSON.parse(tracked('.rulesync/roles.json'));
  delete roles.base;
  return JSON.stringify(roles);
};
const push = (sdlc) => hook(sdlc, sdlc.guard, { tool_input: { command: 'git push' } });

for (const hooks of HOOKS) {
  test(`the push guard refuses a push when roles.json names no base (${hooks})`, () => {
    const sdlc = gate(hooks);
    sdlc.git('symbolic-ref', '--delete', 'refs/remotes/origin/HEAD');
    sdlc.put('.rulesync/roles.json', withoutBase());
    approve(sdlc, 'a.md');
    const pushed = push(sdlc);
    assert.equal(pushed.status, DENIED);
    assert.match(pushed.stderr, /no valid shared-branch "base"/);
  });

  test(`the push guard takes the base from origin/HEAD, so a branch cannot drop it (${hooks})`, () => {
    const sdlc = gate(hooks);
    sdlc.put('.rulesync/roles.json', withoutBase());
    approve(sdlc, 'a.md');
    const pushed = push(sdlc);
    assert.equal(pushed.status, DENIED);
    assert.match(pushed.stderr, /\.rulesync\/roles\.json: locked path/);
  });

  test(`the push guard needs no check in a repo without roles.json (${hooks})`, () => {
    const sdlc = guarded(
      hooks,
      fixture({
        copy: [[hooks, '.rulesync/hooks']],
        files: { '.claude/settings.json': settings(hooks) },
      }),
    );
    approve(sdlc, 'a.md');
    assert.equal(push(sdlc).status, 0);
  });
}

const sideBranch = (sdlc, path) => {
  sdlc.git('switch', '-q', '-c', 'other', 'dev');
  sdlc.put(path, `${Math.random()}\n`);
  const sha = sdlc.commit('feat: other');
  sdlc.git('switch', '-q', 'topic');
  return sha;
};
const pushing = (sdlc, command) => hook(sdlc, sdlc.guard, { tool_input: { command } });

for (const hooks of HOOKS) {
  test(`the push guard judges the commit a refspec sends, not HEAD (${hooks})`, () => {
    const sdlc = gate(hooks);
    approve(sdlc, 'a.md');
    const sha = sideBranch(sdlc, 'b.md');
    assert.equal(pushing(sdlc, 'git push origin topic').status, 0);
    assert.equal(pushing(sdlc, 'git push origin +HEAD:refs/heads/topic').status, 0);
    for (const command of [
      'git push origin other',
      `git push origin ${sha}:refs/heads/topic2`,
      'git push origin topic other',
      'git push origin refs/heads/other:refs/heads/topic2',
    ]) {
      const denied = pushing(sdlc, command);
      assert.equal(denied.status, DENIED, command);
      assert.match(denied.stderr, /no (?:(?:APPROVED|GO) )?review of commit/, command);
    }
  });

  test(`the push guard runs the check on the commit a refspec sends (${hooks})`, () => {
    const sdlc = gate(hooks);
    approve(sdlc, 'a.md');
    const sha = sideBranch(sdlc, '.husky/pre-push');
    sdlc.put(
      '.claude/reviews/other.json',
      JSON.stringify({ sha, verdict: 'GO', round: 1, base: 'dev' }),
    );
    const denied = pushing(sdlc, 'git push origin other');
    assert.equal(denied.status, DENIED);
    assert.match(denied.stderr, /\.husky\/pre-push: locked path/);
  });

  test(`the push guard denies a wildcard or unknown push source (${hooks})`, () => {
    const sdlc = gate(hooks);
    approve(sdlc, 'a.md');
    assert.match(
      pushing(sdlc, "git push origin 'refs/heads/*:refs/heads/z'").stderr,
      /wildcard source/,
    );
    assert.match(pushing(sdlc, 'git push origin nosuch').stderr, /not a commit here/);
  });

  test(`the push guard denies a push whose refspec is configured, not named (${hooks})`, () => {
    const sdlc = gate(hooks);
    approve(sdlc, 'a.md');
    assert.equal(pushing(sdlc, 'git push origin').status, 0);
    for (const command of [
      'git -c remote.origin.push=refs/heads/evil:refs/heads/topic push origin',
      'git push --branches origin',
    ]) {
      assert.match(pushing(sdlc, command).stderr, /without a refspec/, command);
    }
    for (const command of [
      'git config remote.origin.push refs/heads/evil:refs/heads/topic && git push origin',
      'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=push.default GIT_CONFIG_VALUE_0=matching git push origin',
      'git --config-env=remote.origin.push=V push origin',
    ]) {
      assert.match(pushing(sdlc, command).stderr, /without a refspec/, command);
    }
    sdlc.git('config', 'remote.origin.push', 'refs/heads/evil:refs/heads/topic');
    assert.match(pushing(sdlc, 'git push origin').stderr, /without a refspec/);
    sdlc.git('config', '--unset-all', 'remote.origin.push');
    sdlc.git('config', 'push.default', 'matching');
    assert.match(pushing(sdlc, 'git push origin').stderr, /without a refspec/);
    assert.equal(pushing(sdlc, 'git push origin topic').status, 0);
  });
}

const afterCap = (sdlc) => {
  sdlc.put('a.md', `${Math.random()}\n`);
  const reviewed = sdlc.commit('feat: a');
  sdlc.put('b.md', `${Math.random()}\n`);
  const fixed = sdlc.commit('fix: b');
  const record = (name, fields) =>
    sdlc.put(`.claude/reviews/${name}.json`, JSON.stringify({ base: 'dev', ...fields }));
  record('topic', { sha: reviewed, verdict: 'NO-GO', round: 2 });
  const verify = (fields) =>
    record('topic.verify', {
      sha: fixed,
      verdict: 'GO',
      round: 3,
      kind: 'verify',
      previous: reviewed,
      ...fields,
    });
  return { record, verify };
};

test('the openora push guard lets a branch push as a draft once the review rounds are spent', () => {
  const sdlc = gate(HOOKS[0]);
  const { verify } = afterCap(sdlc);
  assert.equal(pushing(sdlc, 'git push origin topic').status, DENIED);
  verify({ verdict: 'NO-GO' });
  assert.equal(pushing(sdlc, 'git push origin topic').status, 0);
});

for (const hooks of HOOKS.slice(1)) {
  test(`the push guard allows one verify round once the review rounds are spent (${hooks})`, () => {
    const sdlc = gate(hooks);
    const { record, verify } = afterCap(sdlc);
    const budget = pushing(sdlc, 'git push origin topic');
    assert.equal(budget.status, DENIED);
    assert.match(
      budget.stderr,
      /review budget used \(2 rounds\): one verify round on the fix diff is allowed, then a person must review or push/,
    );
    verify();
    assert.equal(pushing(sdlc, 'git push origin topic').status, 0);
    verify({ verdict: 'NO-GO' });
    const spent = pushing(sdlc, 'git push origin topic');
    assert.equal(spent.status, DENIED);
    assert.match(
      spent.stderr,
      /review budget and verify round used: a person must review or push from their own terminal/,
    );
    sdlc.put('.claude/reviews/topic.verify.json', '{}');
    record('topic.third', {
      sha: sdlc.git('rev-parse', 'HEAD').trim(),
      verdict: 'GO',
      round: 3,
    });
    const third = pushing(sdlc, 'git push origin topic');
    assert.equal(third.status, DENIED);
    assert.match(third.stderr, /round 3, past 2 review rounds/);
  });
}

const RENDERED = [
  'tools/sdlc/check.mjs',
  '.rulesync/roles.json',
  '.rulesync/hooks/guard-review.mjs',
];
const edit = (sdlc, path) =>
  hook(sdlc, 'guard-generated.mjs', {
    tool_name: 'Write',
    tool_input: { file_path: join(sdlc.repo, path), content: 'x' },
  });

test('the consumer guard-generated denies an edit of the rendered sdlc gate', () => {
  const sdlc = gate(HOOKS[1]);
  for (const path of RENDERED) {
    const denied = edit(sdlc, path);
    assert.equal(denied.status, DENIED, path);
    assert.match(denied.stderr, /pnpm sync:agents/);
  }
  assert.equal(edit(sdlc, 'src/a.ts').status, 0);
});

test('the consumer guard-generated lets the template source repo edit the gate', () => {
  const sdlc = gate(HOOKS[1]);
  sdlc.put('tools/templates/consumer/README.md.tpl', 'x\n');
  sdlc.commit('chore: template');
  sdlc.git('update-ref', 'refs/remotes/origin/dev', 'HEAD');
  for (const path of RENDERED) {
    assert.equal(edit(sdlc, path).status, 0, path);
  }
});

test('the consumer guard-generated is not switched off by a template the base tip lacks', () => {
  for (const place of ['untracked', 'staged', 'committed']) {
    const sdlc = gate(HOOKS[1]);
    sdlc.put('tools/templates/consumer/README.md.tpl', 'x\n');
    if (place === 'staged') {
      sdlc.git('add', 'tools/templates/consumer/README.md.tpl');
    }
    if (place === 'committed') {
      sdlc.commit('chore: template');
    }
    for (const path of RENDERED) {
      assert.equal(edit(sdlc, path).status, DENIED, `${place} ${path}`);
    }
  }
});

test('the openora guard-generated leaves the tracked sdlc gate editable', () => {
  const sdlc = gate(HOOKS[0]);
  for (const path of RENDERED) {
    assert.equal(edit(sdlc, path).status, 0, path);
  }
});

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
  for (const hooks of HOOKS) {
    const content = readFileSync(join(root, hooks, '..', 'hooks.json'), 'utf8');
    assert.doesNotMatch(content, /CLAUDE_PROJECT_DIR/);
    assert.match(content, /git rev-parse --show-toplevel/);
    assert.match(content, /--git-common-dir\)\/\.\.\/\.rulesync\/hooks/);
    assert.ok(content.includes(GUARD[hooks]), hooks);
  }
});
