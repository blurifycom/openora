import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, test } from 'node:test';
import { fixture, root } from './sdlc-repo.mjs';

const TEMPLATE = '## 1. What\n<!-- why -->\n\n## 2. Testing\n';
const sdlc = fixture({
  copy: [['tools/sdlc'], ['.rulesync/roles.json']],
  files: {
    '.github/pull_request_template.md': TEMPLATE,
    'packages/core/drizzle/0000_é.sql': 'select 1;\n',
    'notes.md': 'base\n',
  },
  scripts: { verify: 'true', commitlint: 'true', 'check:boundaries': 'true' },
});
const { put, git, commit, check, repo } = sdlc;
beforeEach(() => sdlc.reset());

test('a clean branch passes every build check and picks a verifier above the implementer', () => {
  put('notes.md', 'changed\n');
  const api = check(['build'], { SDLC_BILLING: 'api' });
  assert.equal(api.status, 0);
  assert.equal(api.report.step, 'build');
  assert.deepEqual(api.report.verifier, { provider: 'anthropic', model: 'claude-sonnet-5-5' });
});

test('a money change keeps the deep verifier on API billing', () => {
  put('packages/core/src/pam/identity/rg-guard.service.ts', 'export {};\n');
  const { report } = check(['build'], { SDLC_BILLING: 'api' });
  assert.deepEqual(report.moneyPaths, ['packages/core/src/pam/identity/rg-guard.service.ts']);
  assert.equal(report.verifier.model, 'opus');
});

test('every known money file is on a money path', () => {
  const known = [
    'compliance/sealed.ts',
    'contracts/adapters/bonus-',
    'contracts/adapters/deposit-hold.ts',
    'contracts/adapters/rng.ts',
    'contracts/adapters/on-ramp.ts',
    'contracts/adapters/swap.ts',
    'contracts/adapters/turnover.ts',
    'contracts/adapters/play-eligibility.ts',
    'contracts/adapters/aggregator.ts',
    'contracts/adapters/gaming-commands.ts',
    'contracts/adapters/exchange-rate-provider.ts',
    'contracts/adapters/deposit-admission.ts',
    'contracts/adapters/game-geo-check.ts',
    'contracts/adapters/geo-ip.ts',
    'contracts/adapters/money-remote.ts',
    'contracts/adapters/money-reporting.ts',
    'contracts/adapters/outbox.ts',
    'contracts/adapters/rg-exclusion-reader.ts',
    'contracts/adapters/rg-standing-reader.ts',
    'contracts/adapters/wager-tracking.ts',
    'contracts/adapters/withdrawal-screener.ts',
    'pam/identity/',
    'server/db/outbox/',
    'wallet/',
  ];
  const tracked = execFileSync('git', ['ls-files', '-z', 'packages/core/src'], {
    cwd: root,
    encoding: 'utf8',
  }).split('\0');
  const money = tracked.filter((path) =>
    known.some((name) => path.startsWith(`packages/core/src/${name}`)),
  );
  const named = [
    'apps/x/withdrawal_pin_lockout.sql',
    'apps/x/playerWithdrawals.ts',
    'apps/x/rankPayout.ts',
  ];
  for (const path of [...money, ...named]) {
    put(path, 'export {};\n// touched\n');
  }
  const { report } = check(['build', '--static']);
  const missed = [...money, ...named].filter((path) => !report.moneyPaths?.includes(path));
  assert.ok(money.length > 40);
  assert.deepEqual(missed, []);
});

test('the branch cannot unlock itself by editing its own role map', () => {
  const config = JSON.parse(sdlc.read('.rulesync/roles.json'));
  put('.rulesync/roles.json', JSON.stringify({ ...config, locked: [], moneyPaths: [] }));
  put('.rulesync/hooks/guard-vcs.mjs', 'process.exit(0);\n');
  put('packages/core/src/wallet/a.ts', 'export {};\n');
  const { failed, report, lines } = check(['build']);
  assert.deepEqual(failed, ['locked']);
  assert.equal(lines('locked').length, 2);
  assert.deepEqual(report.moneyPaths, ['packages/core/src/wallet/a.ts']);
});

test('only a person setting SDLC_ALLOW_LOCKED lets the flag pass a locked path', () => {
  put('.husky/dé', 'exit 0\n');
  assert.deepEqual(check(['build', '--allow-locked']).failed, ['locked']);
  assert.deepEqual(check(['build'], { SDLC_ALLOW_LOCKED: '1' }).failed, ['locked']);
  assert.equal(check(['build', '--allow-locked'], { SDLC_ALLOW_LOCKED: '1' }).status, 0);
});

test('a non-ASCII path still matches the migration and secret checks', () => {
  put('packages/core/drizzle/0000_é.sql', 'select 2;\n');
  put('clé.txt', 'x\n');
  const { failed, lines } = check(['build']);
  assert.deepEqual(failed, ['generated']);
  assert.match(lines('generated')[0], /0000_é\.sql/);
  assert.deepEqual(lines('gitleaks'), []);
});

test('AGENTS.md edited without its rules source fails, with it passes', () => {
  put('AGENTS.md', 'hand edit\n');
  put('packages/core/src/pam/identity/a.ts', 'export {};\n');
  const edited = check(['build']);
  assert.equal(edited.report.step, 'build');
  assert.deepEqual(edited.failed, ['generated']);
  put('.rulesync/rules/overview.md', 'source\n');
  assert.equal(check(['build']).status, 0);
});

test('a red command, a secret and a missing gitleaks each fail with their output', () => {
  put('notes.txt', 'token\n');
  const red = check(['build'], { FAIL_STEP: 'verify', LEAK_UNTRACKED: '1' });
  assert.equal(red.report.step, 'build');
  assert.deepEqual(red.failed, ['gitleaks', 'verify']);
  assert.deepEqual(red.lines('gitleaks'), ['notes.txt:1 generic-api-key']);
  assert.deepEqual(red.lines('verify'), ['boom']);
  const stub = join(sdlc.bin, 'gitleaks');
  renameSync(stub, `${stub}.off`);
  const missing = check(['build']);
  renameSync(`${stub}.off`, stub);
  assert.equal(missing.status, 1);
  assert.match(missing.lines('gitleaks')[0], /gitleaks did not run/);
});

test('a setup error prints JSON and exits 2 instead of counting as a round', () => {
  const setup = (args, extra) => {
    const { status, report } = check(args, extra);
    assert.equal(status, 2);
    assert.equal(report.pass, false);
    return report.error;
  };
  assert.match(setup(['build', '--base', 'nowhere']), /base ref nowhere is missing/);
  assert.match(setup(['deploy']), /unknown step "deploy"/);
  assert.match(setup(['build'], { SDLC_BILLING: 'free' }), /billing/);
  assert.match(setup(['build'], { SDLC_PROVIDER: 'mistral' }), /unknown provider "mistral"/);
  put('.rulesync/roles.local.json', '{');
  assert.match(setup(['build']), /not valid JSON/);
  const outside = spawnSync(process.execPath, [join(repo, 'tools/sdlc/check.mjs')], {
    cwd: sdlc.temp,
    encoding: 'utf8',
  });
  assert.equal(outside.status, 2);
  assert.match(JSON.parse(outside.stdout).error, /not a git repository/);
});

test('the pr step checks every slot of the body, the video and the review records', () => {
  put('apps/web/page.tsx', 'export {};\n');
  const head = commit('feat: page');
  const body = (text) => {
    sdlc.put('.claude/body.md', text);
    return check(['pr', '--static', '--pr-body', '.claude/body.md']);
  };
  const bad = body('## 2. Testing\nran\n\n## 1. What\n<!-- why -->\n');
  assert.equal(bad.report.step, 'pr');
  assert.deepEqual(bad.failed, ['pr-template', 'video', 'review-record', 'verify-stamp']);
  assert.deepEqual(bad.lines('pr-template'), [
    'empty slot: ## 1. What',
    'slot out of order: ## 2. Testing',
    'template comments are still in the body',
  ]);
  put(
    '.claude/reviews/topic.json',
    JSON.stringify({ sha: head, verdict: 'GO', round: 1, base: 'dev' }),
  );
  put('node_modules/.cache/verify-head', `${head}\n`);
  put('.git/info/exclude', 'node_modules\n');
  const good = body('## 1. What\nx\n\n## 2. Testing\nNo visible change: types only\n');
  assert.deepEqual(good.failed, []);
  assert.deepEqual(good.lines('review-record'), []);
  put(
    '.claude/reviews/topic.json',
    JSON.stringify({ sha: head, verdict: 'NO-GO', round: 2, base: 'dev' }),
  );
  const draft = body('## 1. What\nx\n\n## 2. Testing\nNo visible change: types only\n');
  assert.deepEqual(draft.failed, []);
  assert.match(draft.lines('review-record')[0], /needs-human/);
});

test('the consumer template ships the same scripts', () => {
  const names = readdirSync(join(root, 'tools/sdlc'));
  assert.ok(names.includes('role.mjs'));
  for (const name of names) {
    const read = (dir) => readFileSync(join(root, dir, name), 'utf8');
    assert.equal(read('tools/templates/consumer/tools/sdlc'), read('tools/sdlc'), name);
  }
});

test('--head judges the commit, not a working tree that puts the files back', () => {
  put('packages/core/src/wallet/ledger.ts', 'export {};\n');
  const head = commit('feat: ledger');
  rmSync(join(sdlc.repo, 'packages/core/src/wallet/ledger.ts'));
  const { report } = check(['build', '--static', '--head', head]);
  assert.deepEqual(report.moneyPaths, ['packages/core/src/wallet/ledger.ts']);
});

test('a static pipeline run leaves the boundaries to the pipeline, a local one runs them', () => {
  put('a.md', 'x\n');
  const head = commit('docs: a');
  const args = ['build', '--static', '--head', head];
  const local = check(args, { FAIL_STEP: 'check:boundaries' });
  assert.deepEqual(local.failed, ['check:boundaries']);
  const stub = join(sdlc.bin, 'pnpm');
  renameSync(stub, `${stub}.off`);
  const pipeline = check(args, { CI: 'true', PATH: sdlc.bin });
  renameSync(`${stub}.off`, stub);
  assert.deepEqual(pipeline.failed, []);
  assert.deepEqual(pipeline.lines('check:boundaries'), [
    'static run: the pipeline runs this command',
  ]);
});

test('a GO record without a round does not count', () => {
  put('a.md', 'x\n');
  const head = commit('docs: a');
  put('.claude/reviews/topic.json', JSON.stringify({ sha: head, verdict: 'GO', base: 'dev' }));
  const { lines } = check(['build', '--static', '--verdict']);
  assert.match(lines('review-verdict')[0], /no "round"/);
});

test('--head hands the pushed commit to the precheck, not the checked-out one', () => {
  put('src/plain.ts', 'export {};\n');
  const head = commit('feat: plain');
  git('switch', '-q', 'dev');
  put(
    'tools/review-precheck.mjs',
    `if (process.argv.includes('--head') && process.argv.includes('${head}')) console.log('DOMAIN-HIT: compliance src/plain.ts:1 - hit');\n`,
  );
  const { report } = check(['build', '--static', '--head', head]);
  assert.deepEqual(report.moneyPaths, ['src/plain.ts']);
});

test('a GO record with a null round does not count', () => {
  put('a.md', 'x\n');
  const head = commit('docs: a');
  put(
    '.claude/reviews/topic.json',
    JSON.stringify({ sha: head, verdict: 'GO', round: null, base: 'dev' }),
  );
  const { lines } = check(['build', '--static', '--verdict']);
  assert.match(lines('review-verdict')[0], /no "round"/);
});

test('a GO record made against another base does not count', () => {
  put('a.md', 'x\n');
  const head = commit('docs: a');
  const verdict = (base) => {
    put('.claude/reviews/topic.json', JSON.stringify({ sha: head, verdict: 'GO', round: 1, base }));
    return check(['build', '--static', '--verdict']).lines('review-verdict');
  };
  assert.match(verdict('main')[0], /no GO verdict for HEAD/);
  assert.deepEqual(verdict('origin/dev'), []);
  assert.deepEqual(verdict('dev'), []);
});

test('a GO record without a base does not count', () => {
  put('a.md', 'x\n');
  const head = commit('docs: a');
  put('.claude/reviews/topic.json', JSON.stringify({ sha: head, verdict: 'GO', round: 1 }));
  assert.match(
    check(['build', '--static', '--verdict']).lines('review-verdict')[0],
    /no GO verdict/,
  );
});

test('a GO record is judged against the base the check runs with', () => {
  put('a.md', 'x\n');
  commit('docs: a');
  git('update-ref', 'refs/remotes/origin/lower', 'HEAD');
  put('b.md', 'y\n');
  const head = commit('docs: b');
  const verdict = (base) => {
    put('.claude/reviews/topic.json', JSON.stringify({ sha: head, verdict: 'GO', round: 1, base }));
    return check(['build', '--static', '--verdict', '--base', 'origin/lower']).lines(
      'review-verdict',
    );
  };
  assert.deepEqual(verdict('lower'), []);
  assert.match(verdict('dev')[0], /no GO verdict for HEAD/);
});

const moneyVerdict = (model, deep, provider = 'anthropic') => {
  const { providers } = JSON.parse(sdlc.read('.rulesync/roles.json'));
  providers[provider].models.deep = deep ?? providers[provider].models.deep;
  put(
    '.rulesync/roles.local.json',
    JSON.stringify({ provider, allowedProviders: [provider], providers }),
  );
  put('packages/core/src/wallet/a.ts', `export const a = ${Math.random()};\n`);
  const sha = commit('feat: wallet');
  put(
    '.claude/reviews/topic.json',
    JSON.stringify({ sha, verdict: 'GO', round: 1, base: 'dev', model }),
  );
  const lines = check(['build', '--static', '--verdict']).lines('review-verdict');
  rmSync(join(repo, '.rulesync/roles.local.json'));
  return lines;
};

test('the opus alias accepts the full id of any Opus version on a money path', () => {
  for (const model of [
    'claude-opus-5-5',
    'claude-opus-5-6',
    'claude-opus-6',
    'claude-opus-5-6[1m]',
  ]) {
    assert.deepEqual(moneyVerdict(model), [], model);
  }
});

test('the opus alias refuses every model that is not a full Opus id on a money path', () => {
  for (const model of [
    undefined,
    null,
    '',
    'opus',
    'claude-opus',
    'claude-sonnet-5-6',
    'claude-haiku-5-5',
    'gpt-6.2-sol',
    'openrouter/anthropic/claude-opus-5.6',
    'not-claude-opus-5-6',
    'claude-opus-5-6-lookalike',
    'claude-opus-mini-5',
    'claude-opus-5-6\n',
    'CLAUDE-OPUS-5-6',
    ['claude-opus-5-6'],
  ]) {
    assert.match(
      moneyVerdict(model)[0] ?? '',
      /money verifier \(the full id behind the alias opus\)/,
      JSON.stringify(model),
    );
  }
});

test('a full id in the config accepts only that id on a money path', () => {
  assert.deepEqual(moneyVerdict('claude-opus-5-5', 'claude-opus-5-5'), []);
  for (const model of ['claude-opus-5-6', 'claude-opus-5-5[1m]', 'opus']) {
    assert.match(
      moneyVerdict(model, 'claude-opus-5-5')[0] ?? '',
      /money verifier \(claude-opus-5-5\)/,
      model,
    );
  }
});

test('the OpenRouter latest alias accepts only an Opus id routed by OpenRouter', () => {
  assert.deepEqual(
    moneyVerdict('openrouter/anthropic/claude-opus-5.6', undefined, 'openrouter'),
    [],
  );
  for (const model of [
    'openrouter/~anthropic/claude-opus-latest',
    'openrouter/anthropic/claude-sonnet-5.6',
    'openrouter/other/claude-opus-5.6',
    'claude-opus-5-6',
  ]) {
    assert.match(moneyVerdict(model, undefined, 'openrouter')[0] ?? '', /money verifier/, model);
  }
});

const BUDGET =
  'review budget used (2 rounds): one verify round on the fix diff is allowed, then a person must review or push';
const SPENT =
  'review budget and verify round used: a person must review or push from their own terminal';

const afterCap = () => {
  put('a.md', 'x\n');
  const reviewed = commit('docs: a');
  put('b.md', 'y\n');
  const fixed = commit('fix: b');
  const record = (name, fields) =>
    put(`.claude/reviews/${name}.json`, JSON.stringify({ base: 'dev', ...fields }));
  record('topic', { sha: reviewed, verdict: 'NO-GO', round: 2 });
  const verify = (fields, name = 'topic.verify') =>
    record(name, {
      sha: fixed,
      verdict: 'GO',
      round: 3,
      kind: 'verify',
      previous: reviewed,
      ...fields,
    });
  const verdict = () => check(['build', '--static', '--verdict']).lines('review-verdict');
  return { reviewed, fixed, record, verify, verdict };
};

test('one verify round on the fix diff is allowed once the review rounds are spent', () => {
  const { verify, verdict } = afterCap();
  assert.deepEqual(verdict(), [BUDGET]);
  verify();
  assert.deepEqual(verdict(), []);
});

test('a second verify round is denied', () => {
  const { reviewed, verify, verdict } = afterCap();
  verify({ sha: reviewed, verdict: 'NO-GO' }, 'topic.verify-first');
  verify();
  assert.deepEqual(verdict(), [SPENT]);
});

test('a verify round that is not a GO leaves the branch to a person', () => {
  const { verify, verdict } = afterCap();
  verify({ verdict: 'NO-GO' });
  assert.deepEqual(verdict(), [SPENT]);
});

test('a verify round whose previous sha is not an ancestor of HEAD is denied', () => {
  const { reviewed, verify, verdict } = afterCap();
  git('switch', '-q', '-c', 'side', 'dev');
  put('side.md', 'z\n');
  const stray = commit('docs: side');
  git('switch', '-q', 'topic');
  verify({ previous: stray });
  assert.match(verdict()[0], /ancestor of HEAD/);
  verify({ previous: reviewed.slice(0, 12) });
  assert.match(verdict()[0], /ancestor of HEAD/);
});

test('a verify round must follow the last full round and carry round 3', () => {
  const { fixed, record, verify, verdict } = afterCap();
  record('topic', { sha: fixed, verdict: 'NO-GO', round: 1 });
  verify();
  assert.match(verdict()[0], /not the sha of full round 2/);
  verify({ round: 4 });
  assert.match(verdict()[0], /needs "round" 3/);
});

test('a verify round made against another base does not count', () => {
  const { verify, verdict } = afterCap();
  verify({ base: 'main' });
  assert.deepEqual(verdict(), [BUDGET]);
});

test('a third full review round is still denied', () => {
  const { fixed, record, verdict } = afterCap();
  record('topic', { sha: fixed, verdict: 'GO', round: 3 });
  assert.match(verdict()[0], /round 3, past 2 review rounds/);
  assert.match(verdict()[0], /one verify round on the fix diff is allowed/);
});

test('the pr step asks for the sections the classifier triggers', () => {
  const classified = fixture({
    copy: [['tools/sdlc'], ['tools/pr'], ['.rulesync/roles.json']],
    files: { '.github/pull_request_template.md': TEMPLATE, 'notes.md': 'base\n' },
    scripts: { verify: 'true', commitlint: 'true', 'check:boundaries': 'true' },
  });
  classified.reset();
  classified.put(
    'packages/core/src/promo/x/drizzle/migrations/0001_a.sql',
    'CREATE TABLE a (id integer);\n',
  );
  classified.commit('feat: table');
  const body = (text) => {
    classified.put('.claude/body.md', text);
    return classified.check(['pr', '--static', '--pr-body', '.claude/body.md']);
  };
  const always =
    '## Goal\ng\n\n## Decisions\n- d\n\n## What was tested\n- t\n\n## Consumer impact\n- c\n';
  const slots = '## 1. What\nx\n\n## 2. Testing\nNo visible change: table only\n\n';
  const missing = body(`${slots}${always}`);
  assert.ok(missing.lines('pr-template').some((line) => line.includes('## Migration')));
  const filled = body(`${slots}${always}\n## Migration\n- new table, no lock on existing rows\n`);
  assert.ok(!filled.lines('pr-template').some((line) => line.includes('## Migration')));
});

test('a docs-only PR the description check accepts passes the pr template step', () => {
  const classified = fixture({
    copy: [['tools/sdlc'], ['tools/pr'], ['.rulesync/roles.json']],
    files: { '.github/pull_request_template.md': TEMPLATE, 'notes.md': 'base\n' },
    scripts: { verify: 'true', commitlint: 'true', 'check:boundaries': 'true' },
  });
  classified.reset();
  classified.put('docs/guide.md', 'a guide\n');
  classified.commit('docs: guide');
  classified.put('.claude/body.md', '## Goal\nExplain the guide.\n');
  const { lines } = classified.check(['pr', '--static', '--pr-body', '.claude/body.md']);
  assert.deepEqual(lines('pr-template'), []);
});

test('a pr:classify script without the classifier file fails the template step', () => {
  const broken = fixture({
    copy: [['tools/sdlc'], ['.rulesync/roles.json']],
    files: { '.github/pull_request_template.md': TEMPLATE, 'notes.md': 'base\n' },
    scripts: {
      verify: 'true',
      commitlint: 'true',
      'check:boundaries': 'true',
      'pr:classify': 'node tools/pr/classify.mjs',
    },
  });
  broken.reset();
  broken.put('notes.md', 'changed\n');
  broken.commit('docs: notes');
  broken.put('.claude/body.md', '## 1. What\nx\n\n## 2. Testing\nNo visible change: notes\n');
  const { lines } = broken.check(['pr', '--static', '--pr-body', '.claude/body.md']);
  assert.ok(
    lines('pr-template').some((line) =>
      /"pr:classify" script but tools\/pr\/classify\.mjs and tools\/pr\/description-check\.mjs is missing/.test(
        line,
      ),
    ),
  );
});

test('only the guards, their wiring and the pipelines are locked, the rest of the tooling is not', () => {
  put('tools/pr/classify.mjs', 'export {};\n');
  put('.github/pull_request_template.md', 'x\n');
  put('tools/sdlc/notes.md', 'x\n');
  assert.deepEqual(check(['build']).failed, []);
  put('.rulesync/hooks/guard-x.mjs', 'process.exit(0);\n');
  put('.github/workflows/ci.yml', 'name: x\n');
  const { failed, lines } = check(['build']);
  assert.deepEqual(failed, ['locked']);
  assert.deepEqual(
    lines('locked')
      .map((line) => line.split(':')[0])
      .sort(),
    ['.github/workflows/ci.yml', '.rulesync/hooks/guard-x.mjs'],
  );
});
