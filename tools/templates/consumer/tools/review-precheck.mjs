#!/usr/bin/env node
// Deterministic facts for the `review` skill, computed before any reviewer agent spends tokens:
// which changed files are worth an agent's attention, mechanical convention hits on the lines
// this change added, and whether security- or compliance-sensitive code is touched at all.
//
//   pnpm review:precheck --base origin/dev [--head <ref> | --worktree] [--since <sha>]
//
// Diff-scoped on purpose: it reads only lines the change added, so existing code never floods
// the output. It informs and never fails - the review verdict is the gate. Per-repo settings
// live under `reviewPrecheck` in .rulesync/sync.json.
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, resolve } from 'node:path';
// oxlint-disable no-console

const MAX_LINES_PER_CHECK = 25;
const MAX_HITS_PER_DOMAIN = 20;
const E2E_PATH = /(^|\/)e2e\//;
const CODE_FILE = /\.(ts|tsx|js|jsx|mjs|cjs)$/;

const die = (message) => {
  console.error(`review:precheck - ${message}`);
  process.exit(1);
};

const args = (() => {
  const argv = process.argv.slice(2);
  const read = (flag) => {
    const index = argv.indexOf(flag);
    return index === -1 ? undefined : argv[index + 1];
  };
  const base = read('--base');
  const worktree = argv.includes('--worktree');
  if (!base || (worktree && read('--head'))) {
    die('usage: review:precheck --base <ref> [--head <ref> | --worktree] [--since <sha>]');
  }
  return { base, head: read('--head') ?? 'HEAD', since: read('--since'), worktree };
})();

const git = (...gitArgs) =>
  execFileSync('git', gitArgs, {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
const gitOk = (...gitArgs) => spawnSync('git', gitArgs, { stdio: 'ignore' }).status === 0;

const worktreeCommit = () => {
  const dir = mkdtempSync(join(tmpdir(), 'review-precheck-'));
  const env = {
    ...process.env,
    GIT_INDEX_FILE: join(dir, 'index'),
    GIT_AUTHOR_NAME: 'review-precheck',
    GIT_AUTHOR_EMAIL: 'review-precheck@localhost',
    GIT_COMMITTER_NAME: 'review-precheck',
    GIT_COMMITTER_EMAIL: 'review-precheck@localhost',
  };
  const run = (...gitArgs) =>
    execFileSync('git', gitArgs, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    copyFileSync(resolve(git('rev-parse', '--git-path', 'index').trim()), env.GIT_INDEX_FILE);
    run('add', '-A');
    return run('commit-tree', run('write-tree').trim(), '-p', 'HEAD', '-m', 'worktree').trim();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
if (args.worktree) {
  args.head = worktreeCommit();
}
const notes = args.worktree
  ? [`NOTE: --worktree reviews snapshot ${args.head}, not HEAD - diff and save against it`]
  : [];

// Read from the trusted base revision, never the head branch: a PR that widened its own
// extraSkipGlobs to skip review of its own changes must not be able to trust itself.
const config = (() => {
  const path = '.rulesync/sync.json';
  if (!gitOk('cat-file', '-e', `${args.base}:${path}`)) {
    return {};
  }
  try {
    return JSON.parse(git('show', `${args.base}:${path}`)).reviewPrecheck ?? {};
  } catch (err) {
    return die(`${path} is not valid JSON at ${args.base}: ${err.message}`);
  }
})();

const globToRegExp = (glob) =>
  new RegExp(
    `^${glob
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*\//g, '(?:.*/)?')
      .replace(/\*\*/g, '.*')
      .replace(/\*/g, '[^/]*')}$`,
  );

const SKIP_RULES = [
  { reason: 'lockfile', re: /(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lockb?)$/ },
  { reason: 'locale data (see i18n checks)', re: /(^|\/)locales\/.*\.json$/ },
  { reason: 'test', re: /(^|\/)__tests__\/|\.(test|spec)\.[cm]?[jt]sx?$|\.snap$/ },
  {
    reason: 'generated',
    re: /(^|\/)drizzle\/migrations\/meta\/|(^|\/)next-env\.d\.ts$|routeTree\.gen\.ts$/,
  },
  ...(config.extraSkipGlobs ?? []).map((glob) => ({ reason: 'skip glob', re: globToRegExp(glob) })),
];
const skipReason = (path) => SKIP_RULES.find(({ re }) => re.test(path))?.reason;
const under = (paths, file) =>
  (paths ?? []).some((root) => file === root || file.startsWith(`${root.replace(/\/$/, '')}/`));

// ---- scope ---------------------------------------------------------------------------------

const range = `${args.base}...${args.head}`;
if (
  !gitOk('rev-parse', '--verify', '--quiet', args.base) ||
  !gitOk('rev-parse', '--verify', '--quiet', args.head)
) {
  die(`cannot resolve ${args.base} or ${args.head} - fetch them first`);
}

const numstat = new Map(
  git('diff', '--numstat', '--no-renames', range)
    .split('\n')
    .filter(Boolean)
    .map((row) => {
      const [added, deleted, path] = row.split('\t');
      return [path, { added: Number(added) || 0, deleted: Number(deleted) || 0 }];
    }),
);

// ---- added and removed lines ---------------------------------------------------------------

const parseDiff = (diffRange) => {
  const added = [];
  const removed = new Map();
  let oldFile;
  let file;
  let line = 0;
  for (const row of git('diff', '-U0', '--no-renames', diffRange).split('\n')) {
    if (row.startsWith('--- ')) {
      oldFile = row === '--- /dev/null' ? undefined : row.slice(6);
    } else if (row.startsWith('+++ ')) {
      file = row === '+++ /dev/null' ? oldFile : row.slice(6);
    } else if (row.startsWith('@@')) {
      line = Number(row.match(/\+(\d+)/)?.[1] ?? 0);
    } else if (file && row.startsWith('+')) {
      added.push({ file, line, text: row.slice(1) });
      line += 1;
    } else if (file && row.startsWith('-')) {
      removed.set(file, [...(removed.get(file) ?? []), row.slice(1).trim()]);
    }
  }
  return { added, removed };
};

// Hunks since the last review, minus what a base-branch merge brought in: an added line counts
// only where the whole change added it too, a removed line only where the base did not remove it.
const sinceLastReview = (changeDiff) => {
  const sinceDiff = parseDiff(`${args.since}..${args.head}`);
  const mergeBase = (ref) => git('merge-base', ref, args.base).trim();
  const baseMerged = parseDiff(`${mergeBase(args.since)}..${mergeBase(args.head)}`).removed;
  const changeAdded = new Set(changeDiff.added.map(({ file, line }) => `${file}:${line}`));
  return {
    added: sinceDiff.added.filter(({ file, line }) => changeAdded.has(`${file}:${line}`)),
    removed: new Map(
      [...sinceDiff.removed].map(([file, texts]) => [
        file,
        texts.filter((text) => !(baseMerged.get(file) ?? []).includes(text)),
      ]),
    ),
  };
};

let mode = 'full';
let scoped = [...numstat.keys()];
let diff = parseDiff(range);
if (args.since) {
  if (gitOk('merge-base', '--is-ancestor', args.since, args.head)) {
    const changedSince = new Set(
      git('diff', '--name-only', '--no-renames', args.since, args.head).split('\n').filter(Boolean),
    );
    scoped = scoped.filter((path) => changedSince.has(path));
    diff = sinceLastReview(diff);
    mode = 'incremental';
  } else {
    notes.push(`NOTE: --since ${args.since} is not an ancestor of ${args.head} - full review`);
  }
}

const reviewable = scoped.filter((path) => !skipReason(path));
const skipped = scoped.filter((path) => skipReason(path));
const codeFiles = new Set(reviewable.filter((path) => CODE_FILE.test(path)));
const added = diff.added.filter(({ file }) => codeFiles.has(file));
const removed = new Map([...diff.removed].filter(([file]) => codeFiles.has(file)));

// ---- mechanical checks ---------------------------------------------------------------------

const findings = new Map();
const report = (check, severity, location, detail) =>
  findings.set(check, [
    ...(findings.get(check) ?? []),
    `[${severity}] ${location} - ${check} - ${detail}`,
  ]);

const CAST = /\bas\s+(?!const\b)[A-Za-z_$][\w.$]*(?:<[^>]*>)?(?:\[\])?/;
const LIMIT_LITERAL = /\b(limit|pageSize|perPage|take)\s*:\s*\d+\b/;
const LIMIT_CONSTANT = /\b[A-Z][A-Z0-9_]*(LIMIT|PAGE_SIZE|PER_PAGE|MAX_ROWS)\s*=\s*\d+/;
const TS_ENUM = /^\s*(?:export\s+)?(?:declare\s+)?(?:const\s+)?enum\s+\w/;
const HAND_MEMO = /\b(useMemo|useCallback|React\.memo|memo)\s*\(/;
const STRING_LITERAL = /(['"`])((?:\\.|(?!\1).)*)\1/g;
const CLASS_TOKEN = /^[a-z0-9:!\[\]\-/.%#_]+$/;
const NON_CLASS_ATTRIBUTE = /\b(?!class(?:Name)?\b)[\w-]+=\{?\s*$/;
const bannedClassRules = config.bannedClasses ?? [];

for (const { file, line, text } of added) {
  const location = `${file}:${line}`;
  const isReexport =
    /^\s*(import|export)\b/.test(text) ||
    /\*\s+as\s+\w/.test(text) ||
    /^\s*\w+\s+as\s+\w+,?\s*$/.test(text);
  if (!isReexport && CAST.test(text)) {
    report('type-cast', 'WARN', location, `\`${text.match(CAST)[0]}\``);
  }
  const widened = text.trim().replace(/Partial<(Record<.*>)>/, '$1');
  if (widened !== text.trim() && (removed.get(file) ?? []).includes(widened)) {
    report(
      'type-cast',
      'WARN',
      location,
      '`Record` widened to `Partial<Record>` - exhaustiveness check lost',
    );
  }
  const limit = text.match(LIMIT_LITERAL) ?? text.match(LIMIT_CONSTANT);
  if (limit) {
    report(
      'hardcoded-limit',
      'INFO',
      location,
      `\`${limit[0]}\` - rows past it must stay reachable`,
    );
  }
  if (TS_ENUM.test(text)) {
    report('ts-enum', 'WARN', location, '`enum` - use a values + schema + type triple');
  }
  if (under(config.reactCompilerPaths, file) && HAND_MEMO.test(text)) {
    report(
      'hand-memo',
      'WARN',
      location,
      `\`${text.match(HAND_MEMO)[0]}\` under the React Compiler`,
    );
  }
  const bannedTokens = bannedClassRules
    .filter(({ paths }) => under(paths, file))
    .flatMap(({ tokens }) => tokens);
  if (bannedTokens.length > 0) {
    const looksLikeClasses = /class(Name)?\b/.test(text);
    for (const match of text.matchAll(STRING_LITERAL)) {
      const tokens = match[2].trim().split(/\s+/);
      const boundToOtherAttribute = NON_CLASS_ATTRIBUTE.test(text.slice(0, match.index));
      const classShaped = tokens.every((token) => CLASS_TOKEN.test(token));
      if (boundToOtherAttribute || !classShaped || (!looksLikeClasses && tokens.length < 2)) {
        continue;
      }
      const hits = tokens.filter((token) =>
        bannedTokens.some((banned) => token === banned || token.startsWith(`${banned}-`)),
      );
      if (hits.length > 0) {
        report('banned-class', 'WARN', location, `\`${[...new Set(hits)].join(' ')}\``);
      }
    }
  }
}
if (!config.reactCompilerPaths) {
  report('hand-memo', 'INFO', '-', 'not configured (reviewPrecheck.reactCompilerPaths)');
}
if (bannedClassRules.length === 0) {
  report('banned-class', 'INFO', '-', 'not configured (reviewPrecheck.bannedClasses)');
}

// ---- rollout facts -------------------------------------------------------------------------

const MIGRATION_SQL = /(^|\/)migrations\/[^/]+\.sql$/;
const DESTRUCTIVE_SQL =
  /\bDROP\s+TABLE\b|\bDROP\s+COLUMN\b|\bRENAME\s+(TO|COLUMN)\b|\bALTER\s+COLUMN\s+\S+\s+(SET\s+DATA\s+)?TYPE\b|\bSET\s+NOT\s+NULL\b/i;
// One line at a time: drizzle writes one statement per line; a hand-split statement is read by the reviewer.
const ADD_COLUMN_NOT_NULL = /\bADD\s+COLUMN\b(?=.*\bNOT\s+NULL\b)(?!.*\bDEFAULT\b)/i;
const SQL_COMMENT = /\/\*.*?\*\/|--(?!>).*$/g; // keeps drizzle's `--> statement-breakpoint` harmless
const reviewableSet = new Set(reviewable);
for (const { file, line, text } of diff.added) {
  if (!reviewableSet.has(file) || !MIGRATION_SQL.test(file)) continue;
  const sql = text.replace(SQL_COMMENT, '');
  if (DESTRUCTIVE_SQL.test(sql) || ADD_COLUMN_NOT_NULL.test(sql)) {
    report(
      'destructive-migration',
      'WARN',
      `${file}:${line}`,
      'breaks instances still on the previous release; expand first, contract in a later release',
    );
  }
}

const ENV_READ = /\b(?:process\.env\.|import\.meta\.env\.|process\.env\[\s*['"])([A-Za-z_]\w*)/g;
const newEnv = new Map();
const envChecked = new Set();
for (const { file, line, text } of added) {
  for (const [, name] of text.matchAll(ENV_READ)) {
    if (envChecked.has(name)) continue;
    envChecked.add(name);
    const { status } = spawnSync('git', ['grep', '-q', '-w', name, args.base, '--'], {
      stdio: 'ignore',
    });
    if (status === 1) newEnv.set(name, `${file}:${line}`);
    else if (status !== 0)
      notes.push(`NOTE: git grep failed for ${name} at ${args.base} - NEW-ENV is incomplete`);
  }
}

// ---- i18n ----------------------------------------------------------------------------------

const DEFAULT_LOCALE = config.defaultLocale ?? 'en';
const LOCALE_FILE = /^(?:(.+)-)?([a-z]{2}(?:-[A-Z]{2})?)\.json$/;

const flattenKeys = (value, prefix = '') =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.entries(value).flatMap(([key, child]) =>
        flattenKeys(child, prefix ? `${prefix}.${key}` : key),
      )
    : [prefix];
const keysAt = (ref, path) => {
  try {
    return new Set(flattenKeys(JSON.parse(git('show', `${ref}:${path}`))));
  } catch {
    return new Set();
  }
};
const localeFilesIn = (dir) =>
  git('ls-tree', '--name-only', `${args.head}:${dir}`)
    .split('\n')
    .filter((name) => LOCALE_FILE.test(name));
const treeExists = (dir) => gitOk('cat-file', '-e', `${args.head}:${dir}`);

const touchedLocaleDirs = new Set(
  scoped.map((path) => path.match(/^(.*\/locales)\/[^/]+\.json$/)?.[1]).filter(Boolean),
);
const mergeBase = git('merge-base', args.base, args.head).trim();
for (const dir of touchedLocaleDirs) {
  if (!treeExists(dir)) {
    continue;
  }
  const groups = new Map();
  for (const name of localeFilesIn(dir)) {
    const [, prefix = ''] = name.match(LOCALE_FILE);
    groups.set(prefix, [...(groups.get(prefix) ?? []), `${dir}/${name}`]);
  }
  for (const files of groups.values()) {
    if (files.length < 2) {
      continue;
    }
    const headKeys = files.map((path) => ({ path, keys: keysAt(args.head, path) }));
    const baseKeys = files.map((path) => ({ path, keys: keysAt(mergeBase, path) }));
    const baseUnion = new Set(baseKeys.flatMap(({ keys }) => [...keys]));
    const headUnion = new Set(headKeys.flatMap(({ keys }) => [...keys]));
    const newKeys = new Set(
      headKeys.flatMap(({ keys }) => [...keys]).filter((key) => !baseUnion.has(key)),
    );
    const shown = (keys) => {
      const list = [...keys];
      return `${list.slice(0, 5).join(', ')}${list.length > 5 ? ` (+${list.length - 5} more)` : ''}`;
    };
    for (const { path, keys } of headKeys) {
      const addedElsewhere = [...newKeys].filter((key) => !keys.has(key));
      if (addedElsewhere.length > 0) {
        report(
          'i18n-parity',
          'WARN',
          `${path}:1`,
          `missing ${addedElsewhere.length} key(s) a sibling locale added: ${shown(addedElsewhere)}`,
        );
      }
      // Dropped from this locale alone: still present in base and in a sibling at head, so a
      // sibling-only removal never floods the union but still breaks per-file parity.
      const priorKeys = baseKeys.find((entry) => entry.path === path)?.keys ?? new Set();
      const droppedHere = [...priorKeys].filter((key) => !keys.has(key) && headUnion.has(key));
      if (droppedHere.length > 0) {
        report(
          'i18n-parity',
          'WARN',
          `${path}:1`,
          `dropped ${droppedHere.length} key(s) a sibling locale still has: ${shown(droppedHere)}`,
        );
      }
    }
  }
}

const defaultKeysCache = new Map();
const defaultLocaleKeysFor = (file) => {
  let dir = posix.dirname(file);
  while (dir && dir !== '.') {
    const localesDir = `${dir}/locales`;
    if (defaultKeysCache.has(localesDir)) {
      return defaultKeysCache.get(localesDir);
    }
    if (treeExists(localesDir)) {
      const keys = new Set(
        localeFilesIn(localesDir)
          .filter((name) => name.match(LOCALE_FILE)[2] === DEFAULT_LOCALE)
          .flatMap((name) => [...keysAt(args.head, `${localesDir}/${name}`)]),
      );
      defaultKeysCache.set(localesDir, keys);
      return keys;
    }
    dir = posix.dirname(dir);
  }
  return undefined;
};
const T_CALL = /\bt\(\s*['"]([\w.-]+)['"]/g;
for (const { file, line, text } of added) {
  for (const [, rawKey] of text.matchAll(T_CALL)) {
    const keys = defaultLocaleKeysFor(file);
    const key = rawKey.includes(':') ? rawKey.split(':').at(-1) : rawKey;
    const known =
      keys && ['', '_one', '_other', '_zero'].some((suffix) => keys.has(`${key}${suffix}`));
    if (keys && !known) {
      report(
        'i18n-missing-key',
        'INFO',
        `${file}:${line}`,
        `\`${key}\` not in the nearest ${DEFAULT_LOCALE} locale file (another namespace?)`,
      );
    }
  }
}

// ---- domains -------------------------------------------------------------------------------

const DOMAIN_PATTERNS = {
  security: [
    'auth',
    'session',
    'guard',
    'permission',
    'process\\.env',
    'import\\.meta\\.env',
    'secret',
    '\\btoken\\b',
    'webhook',
    'signature',
    'adapter',
    '\\bfetch\\(',
    'dangerouslySetInnerHTML',
    '\\b(href|src)=\\{',
    'password',
    'cookie',
    'cors',
  ],
  compliance: [
    'wallet',
    'ledger',
    // Not a hyphenated utility class such as Tailwind's `text-balance`.
    '(?<!-)balance',
    'deposit',
    'withdraw',
    '\\bkyc\\b',
    'age.?verif',
    'date.?of.?birth',
    '\\bgeo',
    'jurisdiction',
    'self.?exclu',
    'cool.?(off|ing)',
    '\\brg\\b',
    'responsible.?gambl',
    '(deposit|loss|wager|session|time).?limit',
    'wager',
    'bonus',
    'audit',
    '\\baml\\b',
  ],
};
const domainHitFiles = new Map();
const cappedDomains = [];
for (const [domain, defaults] of Object.entries(DOMAIN_PATTERNS)) {
  const patterns = [...defaults, ...(config.domainPatterns?.[domain] ?? [])].map(
    (source) => new RegExp(source, 'i'),
  );
  const hits = [
    ...reviewable.flatMap((path) => {
      const pattern = patterns.find((re) => re.test(path));
      return pattern ? [`${path} - path matches /${pattern.source}/`] : [];
    }),
    ...added.flatMap(({ file, line, text }) => {
      const pattern = patterns.find((re) => re.test(text));
      return pattern ? [`${file}:${line} - /${pattern.source}/`] : [];
    }),
    // A removed line can delete a guard or a limit check as easily as an added line can
    // introduce one - a path with no added domain keyword can still lose one.
    ...[...removed.entries()].flatMap(([file, texts]) =>
      texts.flatMap((text) => {
        const pattern = patterns.find((re) => re.test(text));
        return pattern ? [`${file} - /${pattern.source}/ (removed)`] : [];
      }),
    ),
  ];
  if (hits.length > MAX_HITS_PER_DOMAIN)
    cappedDomains.push(`${domain} hits ${hits.length} past the list cap`);
  domainHitFiles.set(
    domain,
    hits.map((hit) => hit.split(' - ')[0].replace(/:\d+$/, '')),
  );
  findings.set(`domain:${domain}`, [
    `DOMAIN: ${domain} hits ${hits.length}`,
    ...hits.slice(0, MAX_HITS_PER_DOMAIN).map((hit) => `DOMAIN-HIT: ${domain} ${hit}`),
    ...(hits.length > MAX_HITS_PER_DOMAIN
      ? [`DOMAIN-HIT: ${domain} +${hits.length - MAX_HITS_PER_DOMAIN} more`]
      : []),
  ]);
}

// ---- risk tier ----------------------------------------------------------------------------
// Picks the reviewer's effort from what the diff touches, never from the title or its size:
// a 30-line change can still add a route, a table, or a migration.

const BACKEND_PATHS = [
  /(^|\/)(apps\/api|api|server|schema|drizzle|migrations?|migrate|seeds?|contracts?|routers?|routes?|services?|middleware)(\/|\.|$)/,
  /(^|\/)(extensions?|plugins?|jobs?|workers?)\//,
  /-contract\//,
  /\.sql$/,
  /(^|\/)(\.env|env\.ts|Dockerfile|package\.json$)/,
  /(^|\/)\.github\/workflows\//,
  /(^|\/)(\.gitlab-ci\.ya?ml|\.gitlab\/ci\/.*|(docker-)?compose[^/]*\.ya?ml|[^/]*nginx[^/]*|\.npmrc|pnpm-workspace\.yaml|\.rulesync\/sync\.json)$/,
  /(^|\/)(next\.config|middleware|instrumentation)\.[cm]?[jt]s$/,
  /\.html$/,
];
const DOC_FILE = /\.(md|mdx|txt)$/;
const SERVER_MARK = /^\s*['"]use server['"]|['"]server-only['"]/m;
const headText = (path) => {
  const show = spawnSync('git', ['show', `${args.head}:${path}`], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return show.status === 0 ? show.stdout : '';
};
const serverMarked = new Set(
  reviewable.filter((path) => CODE_FILE.test(path) && SERVER_MARK.test(headText(path))),
);
const FRONTEND_LOGIC_PATHS = [/(^|\/)(hooks?|utils?|lib|stores?)\//, /\.[cm]?[jt]s$/];

const isBackend = (path) =>
  serverMarked.has(path) || (!DOC_FILE.test(path) && BACKEND_PATHS.some((re) => re.test(path)));
const isLogic = (path) => !E2E_PATH.test(path) && FRONTEND_LOGIC_PATHS.some((re) => re.test(path));

// A security keyword in a component or a layout ("session" in a skeleton, an `href`) says little;
// the same keyword in a service, a router, or a hook is where the risk lives. Compliance keywords
// stay strong on any screen (an RG or KYC page), and e2e page objects never raise the tier.
function riskTier() {
  // A path hit on a doc or an asset (`docs/wallet.md`) is not code that moves money.
  const compliance = domainHitFiles
    .get('compliance')
    .filter((path) => !E2E_PATH.test(path) && CODE_FILE.test(path));
  if (compliance.length > 0)
    return `critical - compliance hits ${compliance.length} in ${compliance[0]}`;
  const security = domainHitFiles
    .get('security')
    .filter((path) => isBackend(path) || isLogic(path));
  if (security.length > 0) return `high - security hits ${security.length} in ${security[0]}`;
  const backend = reviewable.find(isBackend);
  if (backend) return `high - ${backend} is server-side`;
  const logic = reviewable.find(isLogic);
  if (logic) return `medium - ${logic} is client logic`;
  const keyword = [...domainHitFiles.values()].flat().find((path) => !E2E_PATH.test(path));
  if (keyword) return `medium - domain keyword in ${keyword}`;
  return 'low - components, styles, or copy only';
}

// ---- output --------------------------------------------------------------------------------

const lines = (path) =>
  mode === 'incremental'
    ? {
        added: diff.added.filter(({ file }) => file === path).length,
        deleted: diff.removed.get(path)?.length ?? 0,
      }
    : numstat.get(path);
const totals = scoped.reduce(
  (sum, path) => ({
    added: sum.added + lines(path).added,
    deleted: sum.deleted + lines(path).deleted,
  }),
  { added: 0, deleted: 0 },
);
const reviewableChanged = reviewable.reduce(
  (sum, path) => sum + lines(path).added + lines(path).deleted,
  0,
);

console.log(
  `SCOPE: files ${scoped.length} lines +${totals.added}/-${totals.deleted} reviewable ${reviewable.length} (${reviewableChanged} changed lines) skipped ${skipped.length} mode ${mode}`,
);
const risk = riskTier();
const RUNTIME_FILE = /\.(ts|tsx|js|jsx|mjs|cjs|css|scss|sql)$/;
const roster = () => {
  const runtime = reviewable.filter((path) => RUNTIME_FILE.test(path) || isBackend(path));
  const keywordFiles = [
    ...new Set([...domainHitFiles.values()].flat().filter((path) => !E2E_PATH.test(path))),
  ];
  const rows = [];
  if (runtime.length > 0) {
    rows.push(
      /^low\b/.test(risk)
        ? `ROSTER-ASK: quality - RISK low, ${runtime.length} runtime files, first ${runtime[0]}`
        : `ROSTER: quality - ${runtime.length} runtime files, first ${runtime[0]}`,
    );
  }
  if (/^(high|critical)\b/.test(risk)) {
    rows.push(`ROSTER: risk - RISK ${risk}`);
  } else if (cappedDomains.length > 0) {
    rows.push(`ROSTER: risk - ${cappedDomains[0]}`);
  } else if (keywordFiles.length > 0) {
    rows.push(
      `ROSTER-ASK: risk - domain keywords in ${keywordFiles.length} files outside server and logic code, first ${keywordFiles[0]}`,
    );
  }
  return rows.length > 0
    ? rows
    : [
        'ROSTER: none - no runtime file and no domain keyword; the orchestrator covers every dimension',
      ];
};

console.log(`RISK: ${risk}`);
roster().forEach((row) => console.log(row));
notes.forEach((note) => console.log(note));
reviewable.forEach((path) =>
  console.log(`REVIEWABLE: ${path} +${lines(path).added}/-${lines(path).deleted}`),
);
skipped.forEach((path) => console.log(`SKIPPED: ${path} - ${skipReason(path)}`));
for (const [check, rows] of findings) {
  if (check.startsWith('domain:')) {
    rows.forEach((row) => console.log(row));
    continue;
  }
  rows.slice(0, MAX_LINES_PER_CHECK).forEach((row) => console.log(`PRECHECK: ${row}`));
  if (rows.length > MAX_LINES_PER_CHECK) {
    console.log(`PRECHECK: [INFO] - ${check} - +${rows.length - MAX_LINES_PER_CHECK} more`);
  }
}
[...newEnv].slice(0, MAX_LINES_PER_CHECK).forEach(([name, location]) => {
  console.log(`NEW-ENV: ${name} - ${location}`);
});
if (newEnv.size > MAX_LINES_PER_CHECK) {
  console.log(`NEW-ENV: +${newEnv.size - MAX_LINES_PER_CHECK} more`);
}
