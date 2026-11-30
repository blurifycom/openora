import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(
  new URL('../templates/consumer/tools/review-precheck.mjs', import.meta.url),
);
const repo = realpathSync(mkdtempSync(join(tmpdir(), 'review-precheck-')));
after(() => rmSync(repo, { recursive: true, force: true }));

const git = (...args) =>
  execFileSync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
const write = (files) => {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
  }
};
const commit = (message, files) => {
  write(files);
  git('add', '-A');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', message);
  return git('rev-parse', 'HEAD');
};
const precheck = (...args) =>
  execFileSync('node', [script, ...args], { cwd: repo, encoding: 'utf8' }).split('\n');

git('init', '-q', '-b', 'dev');
commit('base', {
  '.rulesync/sync.json': JSON.stringify({
    reviewPrecheck: {
      bannedClasses: [{ paths: ['apps/web'], tokens: ['btn', 'alert', 'tabs'] }],
      reactCompilerPaths: ['apps/web'],
    },
  }),
  'apps/web/src/mod/locales/en.json': JSON.stringify({ title: 'Title' }),
  'apps/web/src/mod/locales/de.json': JSON.stringify({ title: 'Titel' }),
  'apps/web/src/other/locales/en.json': JSON.stringify({ title: 'Title', greeting: 'Hi' }),
  'apps/web/src/other/locales/fr.json': JSON.stringify({ title: 'Titre', greeting: 'Salut' }),
  'apps/web/src/mod/tone.ts': 'export const TONE: Record<Kind, Tone> = {};\n',
  'apps/web/src/other.ts': 'export const other = 1;\n',
});
git('checkout', '-q', '-b', 'feature');
const firstFeature = commit('feature', {
  'apps/web/src/mod/locales/en.json': JSON.stringify({ title: 'Title', added: 'Added' }),
  'apps/web/src/other/locales/fr.json': JSON.stringify({ title: 'Titre' }),
  'apps/web/src/mod/tone.ts': 'export const TONE: Partial<Record<Kind, Tone>> = {};\n',
  'apps/web/src/mod/page.tsx': [
    "import { a as b } from './x';",
    'const PROVIDERS_LIMIT = 100;',
    'const status = key as Status;',
    'const tabs = useMemo(() => [], []);',
    "const styles = { banner: 'alert alert-error p-4' } as const;",
    "<span className={styles.banner} role=\"alert\" aria-label={t('tabs.left', 'Scroll tabs left')} />",
    "const label = t('added');",
    "const missing = t('nope.key');",
    'const balance = wallet.balance;',
    'export enum Kind { A }',
  ].join('\n'),
  'apps/web/src/mod/__tests__/page.test.tsx': 'const x = y as Z;\n',
  'pnpm-lock.yaml': 'lock\n',
});

test('scopes reviewable files and names every skipped one with its reason', () => {
  const out = precheck('--base', 'dev', '--head', 'feature');
  assert.match(out[0], /^SCOPE: files 6 .* reviewable 2 .* skipped 4 mode full$/);
  assert.ok(out.includes('REVIEWABLE: apps/web/src/mod/page.tsx +10/-0'));
  assert.ok(out.includes('SKIPPED: pnpm-lock.yaml - lockfile'));
  assert.ok(out.includes('SKIPPED: apps/web/src/mod/__tests__/page.test.tsx - test'));
  assert.ok(
    out.includes('SKIPPED: apps/web/src/mod/locales/en.json - locale data (see i18n checks)'),
  );
});

test('reports mechanical checks on added lines only, never on tests or aliases', () => {
  const out = precheck('--base', 'dev', '--head', 'feature').join('\n');
  assert.match(out, /page\.tsx:3 - type-cast - `as Status`/);
  assert.doesNotMatch(out, /page\.tsx:1 - type-cast/);
  assert.doesNotMatch(out, /PRECHECK: .*page\.test\.tsx/);
  assert.doesNotMatch(out, /as const`/);
  assert.match(out, /tone\.ts:1 - type-cast - `Record` widened to `Partial<Record>`/);
  assert.match(out, /page\.tsx:2 - hardcoded-limit - `PROVIDERS_LIMIT = 100`/);
  assert.match(out, /page\.tsx:4 - hand-memo/);
  assert.match(out, /page\.tsx:10 - ts-enum/);
  assert.match(out, /page\.tsx:5 - banned-class - `alert alert-error`/);
  assert.doesNotMatch(out, /page\.tsx:6 - banned-class/);
});

test('flags locale keys a sibling added and t() keys no locale file has', () => {
  const out = precheck('--base', 'dev', '--head', 'feature').join('\n');
  assert.match(out, /de\.json:1 - i18n-parity - missing 1 key\(s\) a sibling locale added: added/);
  assert.doesNotMatch(out, /en\.json:1 - i18n-parity/);
  assert.match(out, /page\.tsx:8 - i18n-missing-key - `nope\.key`/);
  assert.doesNotMatch(out, /`added` not in/);
});

test('flags a key dropped from one locale while a sibling still has it', () => {
  const out = precheck('--base', 'dev', '--head', 'feature').join('\n');
  assert.match(
    out,
    /fr\.json:1 - i18n-parity - dropped 1 key\(s\) a sibling locale still has: greeting/,
  );
});

test('counts domain hits so a reviewer can short-circuit on zero', () => {
  const out = precheck('--base', 'dev', '--head', 'feature');
  assert.ok(out.includes('DOMAIN: compliance hits 1'));
  assert.ok(
    out.some((row) => row.startsWith('DOMAIN-HIT: compliance apps/web/src/mod/page.tsx:9')),
  );
  assert.ok(out.includes('DOMAIN: security hits 0'));
  assert.ok(out.includes('RISK: critical - compliance hits 1 in apps/web/src/mod/page.tsx'));
});

test('--since narrows to files changed after the last review and ignores merged base work', () => {
  git('checkout', '-q', 'dev');
  commit('base moves', { 'apps/web/src/other.ts': 'export const other = 2;\n' });
  git('checkout', '-q', 'feature');
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'merge', '-q', '--no-edit', 'dev');
  commit('fix', {
    'apps/web/src/mod/tone.ts': 'export const TONE: Record<Kind, Tone | null> = {};\n',
  });
  const out = precheck('--base', 'dev', '--head', 'feature', '--since', firstFeature);
  assert.match(out[0], /reviewable 1 .* skipped 0 mode incremental$/);
  assert.ok(out.includes('REVIEWABLE: apps/web/src/mod/tone.ts +1/-1'));
  assert.ok(!out.some((row) => row.includes('other.ts')));
});

test('a --since that is not an ancestor falls back to a full review and says so', () => {
  git('checkout', '-q', '-b', 'stray', 'dev');
  const stray = commit('stray', { 'stray.ts': 'export {};\n' });
  git('checkout', '-q', 'feature');
  const out = precheck('--base', 'dev', '--head', 'feature', '--since', stray);
  assert.match(out[0], /mode full$/);
  assert.ok(out.some((row) => row.startsWith('NOTE: --since')));
});

test('a PR cannot widen its own skip policy: extraSkipGlobs is read from the base revision', () => {
  git('checkout', '-q', '-b', 'spoof-base', 'dev');
  git('checkout', '-q', '-b', 'spoof-head');
  commit('widen own skip policy and touch code', {
    '.rulesync/sync.json': JSON.stringify({ reviewPrecheck: { extraSkipGlobs: ['apps/**'] } }),
    'apps/web/src/mod/tone.ts': 'export const TONE: Record<Kind, Tone> = { x: 1 };\n',
  });
  const out = precheck('--base', 'spoof-base', '--head', 'spoof-head');
  assert.ok(out.some((row) => row.startsWith('REVIEWABLE: apps/web/src/mod/tone.ts')));
  assert.ok(!out.some((row) => row.startsWith('SKIPPED: apps/web/src/mod/tone.ts')));
});

test('a removed line can lose a domain hit as easily as an added line can gain one', () => {
  git('checkout', '-q', '-b', 'guard-base', 'dev');
  commit('add a guard', {
    'apps/web/src/mod/route.ts': 'export function h() {\n  adminGuard.assert();\n}\n',
  });
  git('checkout', '-q', '-b', 'guard-removed');
  commit('remove the guard', { 'apps/web/src/mod/route.ts': 'export function h() {}\n' });
  const out = precheck('--base', 'guard-base', '--head', 'guard-removed').join('\n');
  assert.match(
    out,
    /DOMAIN-HIT: security apps\/web\/src\/mod\/route\.ts - \/.*guard.*\/ \(removed\)/,
  );
  assert.match(out, /^RISK: high - security hits 1 in apps\/web\/src\/mod\/route\.ts$/m);
});

test('--since reports only hunks added after the last review, not the whole file again', () => {
  git('checkout', '-q', 'feature');
  const reviewed = git('rev-parse', 'HEAD');
  git('checkout', '-q', '-b', 'follow-up');
  const page = 'apps/web/src/mod/page.tsx';
  commit('follow-up', {
    [page]: `const late = value as Late;\n${readFileSync(join(repo, page), 'utf8')}`,
  });
  const out = precheck('--base', 'dev', '--head', 'follow-up', '--since', reviewed);
  const text = out.join('\n');
  assert.ok(out.includes(`REVIEWABLE: ${page} +1/-0`));
  assert.match(text, /page\.tsx:1 - type-cast - `as Late`/);
  assert.doesNotMatch(text, /`as Status`/);
  assert.ok(out.includes('DOMAIN: compliance hits 0'));
  assert.ok(out.includes('RISK: low - components, styles, or copy only'));
});

test('a small server-side change is high risk even with no domain keyword', () => {
  git('checkout', '-q', '-b', 'route-base', 'dev');
  git('checkout', '-q', '-b', 'route-added');
  commit('add a route', { 'apps/api/src/routes/games.ts': 'export const byId = 1;\n' });
  const out = precheck('--base', 'route-base', '--head', 'route-added');
  assert.ok(out.includes('RISK: high - apps/api/src/routes/games.ts is server-side'));
});

test('a security keyword only in a component is medium risk, not high', () => {
  git('checkout', '-q', '-b', 'skeleton-base', 'dev');
  git('checkout', '-q', '-b', 'skeleton-added');
  commit('add a skeleton', {
    'apps/web/src/shell/components/header-skeleton.client.tsx':
      'export const HeaderSessionSkeleton = () => null; // session\n',
  });
  const out = precheck('--base', 'skeleton-base', '--head', 'skeleton-added');
  assert.ok(out.some((row) => row.startsWith('DOMAIN-HIT: security ')));
  assert.ok(
    out.includes(
      'RISK: medium - domain keyword in apps/web/src/shell/components/header-skeleton.client.tsx',
    ),
  );
});

test('a compliance word inside a class name or a doc path does not make the change critical', () => {
  git('checkout', '-q', '-b', 'balance-base', 'dev');
  git('checkout', '-q', '-b', 'balance-added');
  commit('style a heading', {
    'apps/web/src/shell/components/title.client.tsx':
      'export const Title = () => <h1 className="text-balance" />;\n',
    'docs/wallet-notes.md': 'notes\n',
  });
  const out = precheck('--base', 'balance-base', '--head', 'balance-added');
  assert.ok(!out.some((row) => row.startsWith('RISK: critical')), out.join('\n'));
});

test('middleware, api folders, workflows and plain .mjs logic are not low risk', () => {
  for (const [name, path, tier] of [
    ['mw', 'apps/web/src/middleware.tsx', 'high'],
    ['api', 'apps/web/src/api/client.tsx', 'high'],
    ['wf', '.github/workflows/ci.yml', 'high'],
    ['mjs', 'apps/web/src/format.mjs', 'medium'],
  ]) {
    git('checkout', '-q', '-b', `${name}-base`, 'dev');
    git('checkout', '-q', '-b', `${name}-added`);
    commit(name, { [path]: 'export const x = 1;\n' });
    const out = precheck('--base', `${name}-base`, '--head', `${name}-added`);
    assert.ok(
      out.some((row) => row.startsWith(`RISK: ${tier} `)),
      `${path}: ${out.join('\n')}`,
    );
  }
});

test('destructive migration statements are flagged; comments, CREATE TABLE and a defaulted column are not', () => {
  git('checkout', '-q', '-b', 'mig-base', 'dev');
  git('checkout', '-q', '-b', 'mig-added');
  const file = 'apps/api/drizzle/migrations/0001_x.sql';
  commit('migrate', {
    [file]: [
      'ALTER TABLE t DROP COLUMN c;',
      'ALTER TABLE t ADD COLUMN d int NOT NULL;',
      'ALTER TABLE t ADD COLUMN e int NOT NULL DEFAULT 0;',
      '-- RENAME TO is planned for a later release',
      'CREATE TABLE u (id int NOT NULL);',
      'ALTER TABLE t ALTER COLUMN f SET NOT NULL;--> statement-breakpoint',
    ].join('\n'),
  });
  const out = precheck('--base', 'mig-base', '--head', 'mig-added');
  assert.ok(out.some((row) => row.startsWith(`REVIEWABLE: ${file} `)));
  const hits = out.filter((row) => row.includes('destructive-migration'));
  assert.deepEqual(
    hits.map((row) => row.match(/0001_x\.sql:(\d+)/)[1]),
    ['1', '2', '6'],
    out.join('\n'),
  );
});

test('NEW-ENV lists only env vars absent at the base ref, once each', () => {
  git('checkout', '-q', '-b', 'env-base', 'dev');
  commit('old env', { 'apps/api/src/old.ts': 'export const o = process.env.OLD_ONE;\n' });
  git('checkout', '-q', '-b', 'env-added');
  commit('new env', {
    'apps/api/src/cfg.ts': [
      "export const a = process.env['NEW_ONE'];",
      'export const b = process.env.OLD_ONE;',
      'export const c = process.env.NEW_ONE;',
    ].join('\n'),
  });
  const out = precheck('--base', 'env-base', '--head', 'env-added');
  assert.deepEqual(
    out.filter((row) => row.startsWith('NEW-ENV:')),
    ['NEW-ENV: NEW_ONE - apps/api/src/cfg.ts:1'],
  );
});

test('ROSTER spawns only the lenses the diff needs', () => {
  for (const [name, files, want, unwanted, baseFiles] of [
    [
      'docs',
      { 'docs/guide.md': 'notes\n' },
      ['ROSTER: none - '],
      ['ROSTER: quality', 'ROSTER: risk', 'ROSTER-ASK'],
    ],
    [
      'ui',
      { 'apps/web/src/shell/components/card.tsx': 'export const Card = () => null;\n' },
      ['ROSTER-ASK: quality - RISK low, 1 runtime files'],
      ['ROSTER: quality', 'ROSTER: risk', 'ROSTER-ASK: risk', 'ROSTER: none'],
    ],
    [
      'srv',
      { 'apps/api/src/routes/games.ts': 'export const byId = 1;\n' },
      ['ROSTER: quality - ', 'ROSTER: risk - RISK high'],
      ['ROSTER-ASK', 'ROSTER: none'],
    ],
    [
      'money',
      { 'apps/web/src/hooks/use-wallet.ts': 'export const withdraw = 1;\n' },
      ['ROSTER: quality - ', 'ROSTER: risk - RISK critical'],
      ['ROSTER-ASK'],
    ],
    [
      'kw',
      {
        'apps/web/src/shell/components/session-skeleton.tsx':
          'export const S = () => null; // session\n',
      },
      ['ROSTER: quality - ', 'ROSTER-ASK: risk - domain keywords in 1 files'],
      ['ROSTER: risk', 'ROSTER: none'],
    ],
    [
      'kwdoc',
      { 'docs/wallet-notes.md': 'notes\n' },
      ['ROSTER-ASK: risk - '],
      ['ROSTER: quality', 'ROSTER: risk', 'ROSTER: none'],
    ],
    [
      'apidoc',
      { 'docs/api/games.md': 'notes\n' },
      ['ROSTER: none - '],
      ['ROSTER: quality', 'ROSTER: risk'],
    ],
    [
      'deps',
      { 'package.json': '{"dependencies":{"left-pad":"1.0.0"}}\n' },
      ['ROSTER: quality - ', 'ROSTER: risk - RISK high'],
      ['ROSTER-ASK', 'ROSTER: none'],
    ],
    [
      'gitlab',
      { '.gitlab-ci.yml': 'stages: [build]\n' },
      ['ROSTER: quality - ', 'ROSTER: risk - RISK high'],
      ['ROSTER-ASK', 'ROSTER: none'],
    ],
    [
      'ghwf',
      { '.github/workflows/ci.yml': 'on: push\n' },
      ['ROSTER: quality - ', 'ROSTER: risk - RISK high'],
      ['ROSTER-ASK', 'ROSTER: none'],
    ],
    [
      'envex',
      { '.env.example': 'FOO=\n' },
      ['ROSTER: quality - ', 'ROSTER: risk - RISK high'],
      ['ROSTER-ASK', 'ROSTER: none'],
    ],
    [
      'nginx',
      { 'apps/infra/docker/nginx.conf.template': 'server {}\n' },
      ['ROSTER: quality - ', 'ROSTER: risk - RISK high'],
      ['ROSTER-ASK', 'ROSTER: none'],
    ],
    [
      'nextcfg',
      { 'apps/web/next.config.ts': 'export default {};\n' },
      ['ROSTER: quality - ', 'ROSTER: risk - RISK high'],
      ['ROSTER-ASK', 'ROSTER: none'],
    ],
    [
      'action',
      { 'apps/web/src/app/send.ts': "'use server';\nexport const send = 1;\n" },
      ['ROSTER: quality - ', 'ROSTER: risk - RISK high'],
      ['ROSTER-ASK', 'ROSTER: none'],
    ],
    [
      'hookkw',
      { 'apps/web/src/hooks/use-login.ts': 'export const token = 1;\n' },
      ['ROSTER: quality - ', 'ROSTER: risk - RISK high'],
      ['ROSTER-ASK', 'ROSTER: none'],
    ],
    [
      'oldaction',
      { 'apps/web/src/app/pay.ts': "'use server';\nexport const pay = 2;\n" },
      ['ROSTER: quality - ', 'ROSTER: risk - RISK high'],
      ['ROSTER-ASK', 'ROSTER: none'],
      { 'apps/web/src/app/pay.ts': "'use server';\nexport const pay = 1;\n" },
    ],
    [
      'uihref',
      { 'apps/web/src/shell/components/nav.tsx': 'export const Nav = () => null;\n' },
      ['ROSTER: quality - ', 'ROSTER-ASK: risk - '],
      ['ROSTER: risk', 'ROSTER: none'],
      {
        'apps/web/src/shell/components/nav.tsx':
          'export const Nav = () => null;\nconst a = <a href={url} />;\n',
      },
    ],
    [
      'unguard',
      { 'apps/web/src/shell/components/gate.tsx': 'export const Gate = () => null;\n' },
      ['ROSTER: quality - ', 'ROSTER-ASK: risk - '],
      ['ROSTER: risk', 'ROSTER: none'],
      {
        'apps/web/src/shell/components/gate.tsx':
          'export const Gate = () => null;\nif (!password) throw new Error();\n',
      },
    ],
  ]) {
    git('checkout', '-q', '-b', `roster-${name}-base`, 'dev');
    if (baseFiles) {
      commit(`${name}-base`, baseFiles);
    }
    git('checkout', '-q', '-b', `roster-${name}`);
    commit(name, files);
    const out = precheck('--base', `roster-${name}-base`, '--head', `roster-${name}`);
    for (const prefix of want) {
      assert.ok(
        out.some((row) => row.startsWith(prefix)),
        `${name} wants ${prefix}:\n${out.join('\n')}`,
      );
    }
    for (const prefix of unwanted) {
      assert.ok(
        !out.some((row) => row.startsWith(prefix)),
        `${name} must not print ${prefix}:\n${out.join('\n')}`,
      );
    }
  }
});

test('--worktree reads uncommitted and untracked changes without moving HEAD or the index', () => {
  git('checkout', '-q', '-b', 'worktree-base', 'dev');
  const head = git('rev-parse', 'HEAD');
  write({
    'apps/web/src/other.ts': 'export const other = 3;\n',
    'apps/api/src/untracked.ts': 'export const untracked = 1;\n',
  });
  const out = precheck('--base', 'dev', '--worktree');
  assert.ok(out.some((row) => row.startsWith('NOTE: --worktree reviews snapshot ')));
  assert.throws(() => precheck('--base', 'dev', '--worktree', '--head', 'dev'));
  assert.ok(out.includes('REVIEWABLE: apps/web/src/other.ts +1/-1'));
  assert.ok(out.includes('REVIEWABLE: apps/api/src/untracked.ts +1/-0'));
  assert.equal(git('rev-parse', 'HEAD'), head);
  assert.equal(git('diff', '--cached', '--name-only'), '');
  git('checkout', '-q', '--', '.');
  git('clean', '-qfd');
});
