#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs, stripVTControlCharacters } from 'node:util';
import {
  gitOutput,
  loadConfig,
  mainCheckout,
  moneyVerifierModels,
  resolveRole,
  SetupError,
} from './role.mjs';

const MAX_LINES = 40;
const TEMPLATES = [
  '.github/pull_request_template.md',
  '.gitlab/merge_request_templates/Default.md',
];
const DIFF_CHECKS = ['generated', 'locked', 'gitleaks', 'circular', 'commitlint', 'verify'];
const STEPS = {
  build: DIFF_CHECKS,
  test: ['verify'],
  review: DIFF_CHECKS,
  pr: [...DIFF_CHECKS, 'template', 'video', 'review-record', 'verify-stamp', 'ci'],
  ci: ['ci'],
};
const GO = /^(?:APPROVED|GO\b)/i;
const UI_FILE = /\.(tsx|jsx|vue|svelte|css|scss|html)$|(^|\/)locales?\/[^/]+\.json$/;
const TEST_FILE = /(^|\/)(__tests__|__mocks__|e2e)\/|\.(test|spec|stories)\./;
const VIDEO =
  /(\/uploads\/|https?:\/\/)\S*\.(webm|mp4|mov|m4v)\b|^\s*https:\/\/github\.com\/user-attachments\/assets\/\S+\s*$|no visible (screen )?change:\s*\S/im;

const rows = (text) => text.split('\n').filter(Boolean);
const fields = (text) => text.split('\0').filter(Boolean);
const result = (name, lines) => ({ name, pass: lines.length === 0, lines });
const skipped = (name, reason) => ({ name, pass: true, skipped: true, lines: [reason] });
const tail = (child) =>
  rows(stripVTControlCharacters(`${child.stdout ?? ''}\n${child.stderr ?? ''}`)).slice(-MAX_LINES);

const changed = (mergeBase, other) => {
  const tracked = fields(
    gitOutput('.', [
      'diff',
      '--name-status',
      '--no-renames',
      '-z',
      mergeBase,
      ...(other ? [other] : []),
    ]),
  );
  const untracked = other
    ? []
    : fields(gitOutput('.', ['ls-files', '--others', '--exclude-standard', '-z']));
  const changes = [];
  for (let index = 0; index < tracked.length; index += 2) {
    changes.push({ status: tracked[index], path: tracked[index + 1] });
  }
  return { changes: [...changes, ...untracked.map((path) => ({ status: 'A', path }))], untracked };
};

const words = (path) => path.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
const matching = (paths, patterns, view = (path) => path) => {
  const expressions = patterns.map((pattern) => new RegExp(pattern, 'i'));
  return paths.filter((path) =>
    expressions.some((expression) => expression.test(path) || expression.test(view(path))),
  );
};

const script = (name, { scripts, isStatic }, args = [name]) => {
  if (isStatic) {
    return skipped(name, 'static run: the pipeline runs this command');
  }
  if (!scripts[name]) {
    return skipped(name, `package.json has no "${name}" script`);
  }
  const child = spawnSync('pnpm', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (child.status === 0) {
    return result(name, []);
  }
  const output = tail(child);
  return result(name, output.length > 0 ? output : [`pnpm failed: ${child.error?.message}`]);
};

const GITLEAKS_DEFAULTS = '[extend]\nuseDefault = true\n';

const trustedGitleaksFiles = (root, baseRef) => {
  const dir = mkdtempSync(join(tmpdir(), 'sdlc-gitleaks-'));
  const config = join(dir, 'gitleaks.toml');
  const ignore = join(dir, 'gitleaksignore');
  const show = (name) => {
    try {
      return gitOutput(root, ['show', `${baseRef}:${name}`]);
    } catch {
      return undefined;
    }
  };
  const ignoreText = show('.gitleaksignore') ?? '';
  writeFileSync(config, show('.gitleaks.toml') ?? GITLEAKS_DEFAULTS);
  writeFileSync(ignore, ignoreText);
  return { dir, config, ignore, ignoreText };
};

const workingIgnoreDiffers = (expected) => {
  const path = resolve('.gitleaksignore');
  return (existsSync(path) ? readFileSync(path, 'utf8') : '') !== expected;
};

const gitleaks = ({ root, baseRef, mergeBase, head, untracked }) => {
  const scopes = [
    ['git', '--log-opts', `${mergeBase}..${head}`, '.'],
    ['git', '--pre-commit', '.'],
    ['git', '--staged', '.'],
    ...untracked.map((path) => ['dir', path]),
  ];
  const trusted = trustedGitleaksFiles(root, baseRef);
  try {
    if (workingIgnoreDiffers(trusted.ignoreText)) {
      return result('gitleaks', [
        '.gitleaksignore differs from the base tip; gitleaks loads it from the scanned directory, so it cannot be trusted',
      ]);
    }
    const lines = scopes.flatMap((scope) => {
      const child = spawnSync(
        'gitleaks',
        [
          ...scope,
          '--config',
          trusted.config,
          '--gitleaks-ignore-path',
          trusted.ignore,
          '--ignore-gitleaks-allow',
          '--redact',
          '--no-banner',
          '--log-level',
          'error',
          '--report-format',
          'json',
          '--report-path',
          '-',
        ],
        {
          encoding: 'utf8',
          maxBuffer: 64 * 1024 * 1024,
          env: { ...process.env, GIT_ATTR_SOURCE: baseRef },
        },
      );
      if (child.status === 0) {
        return [];
      }
      if (child.error || !child.stdout?.trim().startsWith('[')) {
        const reason = child.error?.message ?? stripVTControlCharacters(child.stderr).trim();
        return [`gitleaks did not run: ${reason}`];
      }
      return JSON.parse(child.stdout).map(
        (leak) => `${leak.File}:${leak.StartLine} ${leak.RuleID}`,
      );
    });
    return result('gitleaks', [...new Set(lines)]);
  } finally {
    rmSync(trusted.dir, { recursive: true, force: true });
  }
};

const generated = ({ changes, paths }) => {
  const hasSource = paths.some((path) => path.startsWith('.rulesync/rules/'));
  return result('generated', [
    ...changes
      .filter(
        ({ status, path }) => status !== 'A' && /\/drizzle\/.*(\.sql|_snapshot\.json)$/.test(path),
      )
      .map(
        ({ path }) => `${path}: an existing migration was edited or removed; generate a new one`,
      ),
    ...paths
      .filter((path) => /^(AGENTS|CLAUDE)\.md$/.test(path) && !hasSource)
      .map((path) => `${path}: generated from .rulesync/rules, which did not change`),
  ]);
};

const locked = ({ config, paths, allowLocked }) => {
  const hits = matching(paths, config.locked);
  return allowLocked
    ? { name: 'locked', pass: true, lines: hits }
    : result(
        'locked',
        hits.map((path) => `${path}: locked path, a person has to ask for this change`),
      );
};

const CLASSIFIER = 'tools/pr/classify.mjs';
const DESCRIPTION_CHECK = 'tools/pr/description-check.mjs';

const triggeredSections = ({ mergeBase, head, body, scripts }) => {
  const missing = [CLASSIFIER, DESCRIPTION_CHECK].filter((path) => !existsSync(path));
  if (missing.length > 0) {
    return scripts['pr:classify']
      ? [`package.json has a "pr:classify" script but ${missing.join(' and ')} is missing`]
      : undefined;
  }
  const classified = spawnSync(
    process.execPath,
    [CLASSIFIER, '--base', mergeBase, '--head', head],
    {
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    },
  );
  if (classified.status !== 0) {
    return ['the PR classifier failed:', ...tail(classified)];
  }
  const dir = mkdtempSync(join(tmpdir(), 'sdlc-classify-'));
  try {
    const file = join(dir, 'classify.json');
    writeFileSync(file, classified.stdout);
    const checked = spawnSync(
      process.execPath,
      [DESCRIPTION_CHECK, '--classify', file, '--body', body],
      { encoding: 'utf8' },
    );
    return checked.status === 0 ? [] : tail(checked);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const templateSlots = (file, text) => {
  const strip = (raw) => raw.replace(/<!--[\s\S]*?-->/g, '');
  const slot = (heading) => heading.match(/^## (\d+)\./)?.[1] ?? heading;
  const sections = (raw) =>
    raw
      .split(/^(?=## )/m)
      .filter((part) => part.startsWith('## '))
      .map((part) => {
        const [heading, ...rest] = part.split('\n');
        return { key: slot(heading.trim()), heading: heading.trim(), text: rest.join('\n').trim() };
      });
  const filled = sections(strip(text));
  const lines = [];
  let last = -1;
  for (const expected of sections(strip(readFileSync(file, 'utf8')))) {
    const index = filled.findIndex((section) => section.key === expected.key);
    if (index === -1) {
      lines.push(`missing slot: ${expected.heading}`);
    } else if (!filled[index].text) {
      lines.push(`empty slot: ${expected.heading}`);
    } else if (index < last) {
      lines.push(`slot out of order: ${expected.heading}`);
    }
    last = Math.max(last, index);
  }
  return lines;
};

const template = ({ body, mergeBase, head, scripts }) => {
  const file = TEMPLATES.find((path) => existsSync(path));
  if (!file) {
    return skipped('pr-template', 'the repo has no PR/MR template');
  }
  if (body === undefined) {
    return skipped('pr-template', 'no --pr-body given');
  }
  const text = readFileSync(body, 'utf8');
  const lines = triggeredSections({ mergeBase, head, body, scripts }) ?? templateSlots(file, text);
  if (text.includes('<!--')) {
    lines.push('template comments are still in the body');
  }
  return result('pr-template', lines);
};

const video = ({ paths, body }) => {
  const ui = paths.filter((path) => UI_FILE.test(path) && !TEST_FILE.test(path));
  if (body === undefined) {
    return skipped('video', 'no --pr-body given');
  }
  return result(
    'video',
    ui.length === 0 || VIDEO.test(readFileSync(body, 'utf8'))
      ? []
      : [
          `UI files changed (${ui.slice(0, 3).join(', ')}): the body needs a walkthrough video or "No visible change: <why>"`,
        ],
  );
};

const records = (root) =>
  [...new Set([root, mainCheckout(root)])].flatMap((dir) => {
    const reviews = join(dir, '.claude', 'reviews');
    if (!existsSync(reviews)) {
      return [];
    }
    return readdirSync(reviews)
      .filter((name) => name.endsWith('.json'))
      .flatMap((name) => {
        try {
          return [JSON.parse(readFileSync(join(reviews, name), 'utf8'))];
        } catch {
          return [];
        }
      });
  });

const FULL_SHA = /^[0-9a-f]{40}$/;
const shaOf = (record) => String(record?.sha ?? '').toLowerCase();
const isVerify = (record) => record?.kind === 'verify';
const sameBase = (record, baseRef) =>
  String(record?.base ?? '').replace(/^origin\//, '') === baseRef.replace(/^origin\//, '');
const isAncestor = (root, older, newer) =>
  FULL_SHA.test(older) &&
  spawnSync('git', ['-C', root, 'merge-base', '--is-ancestor', older, newer]).status === 0;

const budgetUsed = (rounds) =>
  `review budget used (${rounds} rounds): one verify round on the fix diff is allowed, then a person must review or push`;
const verifyUsed =
  'review budget and verify round used: a person must review or push from their own terminal';

const verifyProblem = ({ record, full, verifies, root, head, rounds }) => {
  const previous = String(record.previous ?? '').toLowerCase();
  if (record.round !== rounds + 1) {
    return `a verify record needs "round" ${rounds + 1}, the round after the ${rounds} full rounds`;
  }
  if (!FULL_SHA.test(previous) || previous === head || !isAncestor(root, previous, head)) {
    return 'a verify record needs "previous", the full sha of the last reviewed commit, an ancestor of HEAD';
  }
  if (!full.some((entry) => shaOf(entry) === previous && entry.round === rounds)) {
    return `"previous" is not the sha of full round ${rounds}: a verify round follows the last full round only`;
  }
  if (
    verifies.filter((entry) => String(entry.previous ?? '').toLowerCase() === previous).length > 1
  ) {
    return verifyUsed;
  }
  return undefined;
};

const moneyModelProblem = (config, moneyPaths, reviewed, kind) => {
  const models = moneyPaths.length > 0 ? moneyVerifierModels(config) : undefined;
  return !models || reviewed.some((record) => models.includes(record.model))
    ? []
    : [
        `money paths changed: the ${kind} needs "model" to be the money verifier (${[...new Set(models)].join(' or ')})`,
      ];
};

const reviewVerdict = ({ config, root, baseRef, head, moneyPaths, isPipeline }) => {
  if (isPipeline) {
    return skipped('review-verdict', 'review records stay on the machine that reviewed');
  }
  const { reviewRounds } = config.limits;
  const pool = records(root).filter((record) => sameBase(record, baseRef));
  const verifies = pool.filter(isVerify);
  const full = pool.filter((record) => !isVerify(record));
  const approved = pool.filter(
    (record) => shaOf(record) === head && GO.test(String(record?.verdict ?? '')),
  );
  if (approved.length === 0) {
    const inHistory = (record) => isAncestor(root, shaOf(record), head);
    const capped = full.some((record) => record.round >= reviewRounds && inHistory(record));
    return result('review-verdict', [
      verifies.some(inHistory)
        ? verifyUsed
        : capped
          ? budgetUsed(reviewRounds)
          : 'no GO verdict for HEAD in .claude/reviews',
    ]);
  }
  const outcomes = approved.map((record) => {
    if (isVerify(record)) {
      const problem = verifyProblem({ record, full, verifies, root, head, rounds: reviewRounds });
      return problem ? { problem } : { record };
    }
    if (!Number.isInteger(record.round) || record.round < 1) {
      return { problem: 'the GO record has no "round"' };
    }
    return record.round <= reviewRounds
      ? { record }
      : {
          problem: `the GO record is round ${record.round}, past ${reviewRounds} review rounds: ${
            verifies.length > 0 ? verifyUsed : budgetUsed(reviewRounds)
          }`,
        };
  });
  const valid = outcomes.flatMap((outcome) => (outcome.record ? [outcome.record] : []));
  if (valid.length === 0) {
    return result('review-verdict', [...new Set(outcomes.map((outcome) => outcome.problem))]);
  }
  return result('review-verdict', moneyModelProblem(config, moneyPaths, valid, 'GO record'));
};

const reviewRecord = ({ config, root, baseRef, head, moneyPaths, isPipeline }) => {
  if (isPipeline) {
    return skipped('review-record', 'review records stay on the machine that reviewed');
  }
  const reviewed = records(root).filter(
    (record) =>
      sameBase(record, baseRef) &&
      shaOf(record) === head &&
      /^(?:APPROVED|GO|NO-GO)\b/i.test(String(record?.verdict ?? '')),
  );
  if (reviewed.length === 0) {
    return result('review-record', [
      'no review record for HEAD in .claude/reviews: run the review',
    ]);
  }
  const problems = moneyModelProblem(config, moneyPaths, reviewed, 'review record');
  if (problems.length > 0) {
    return result('review-record', problems);
  }
  return reviewed.some((record) => GO.test(String(record.verdict)))
    ? result('review-record', [])
    : {
        name: 'review-record',
        pass: true,
        lines: [
          'NO-GO: open the pull request as a draft with the needs-human label and list the open findings in it',
        ],
      };
};

const verifyStamp = ({ root, head, isPipeline }) => {
  if (isPipeline) {
    return skipped('verify-stamp', 'the pipeline runs verify itself');
  }
  const common = join(mainCheckout(root), '.git', 'verified-heads');
  const single = join(root, 'node_modules', '.cache', 'verify-head');
  const stamps = [common, single]
    .filter((path) => existsSync(path))
    .flatMap((path) => rows(readFileSync(path, 'utf8')));
  const isClean = gitOutput(root, ['status', '--porcelain']).trim() === '';
  return result(
    'verify-stamp',
    stamps.includes(head) && isClean
      ? []
      : ['no verify stamp for HEAD: commit, then run `pnpm verify` on the clean checkout'],
  );
};

const ciStatus = ({ isPipeline }) => {
  if (isPipeline) {
    return skipped('ci', 'this run is part of the pipeline');
  }
  const isGitlab = existsSync('.gitlab-ci.yml');
  const [command, args] = isGitlab
    ? ['glab', ['mr', 'view', '--output', 'json']]
    : ['gh', ['pr', 'view', '--json', 'statusCheckRollup']];
  const child = spawnSync(command, args, { encoding: 'utf8' });
  if (child.status !== 0) {
    return skipped('ci', `no PR/MR to read with ${command}`);
  }
  const data = JSON.parse(child.stdout);
  const red = /FAILURE|ERROR|CANCELL?ED|TIMED_OUT|ACTION_REQUIRED|^failed$/i;
  const runs = isGitlab ? [data.head_pipeline].filter(Boolean) : (data.statusCheckRollup ?? []);
  return result(
    'ci',
    runs
      .filter((run) => red.test(run.conclusion || run.state || run.status || ''))
      .map((run) => `${run.name ?? run.context ?? 'pipeline'} is red`),
  );
};

const precheckMoney = (mergeBase, committed) => {
  const tool = join('tools', 'review-precheck.mjs');
  if (!existsSync(tool)) {
    return { paths: [], failure: undefined };
  }
  const child = spawnSync(
    process.execPath,
    [tool, '--base', mergeBase, ...(committed ? ['--head', committed] : ['--worktree'])],
    {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  if (child.status !== 0) {
    return { paths: [], failure: result('money-precheck', tail(child)) };
  }
  const hits = rows(child.stdout).flatMap((line) => {
    const hit = line.match(/^DOMAIN-HIT: compliance (.+?)(?::\d+)? - /);
    return hit && /\.([cm]?[jt]sx?|sql)$/.test(hit[1]) ? [hit[1]] : [];
  });
  return { paths: hits, failure: undefined };
};

const run = () => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      base: { type: 'string' },
      head: { type: 'string' },
      'pr-body': { type: 'string' },
      static: { type: 'boolean', default: false },
      verdict: { type: 'boolean', default: false },
      reviewed: { type: 'boolean', default: false },
      'allow-locked': { type: 'boolean', default: false },
    },
  });
  const step = positionals[0] ?? 'build';
  if (!STEPS[step]) {
    throw new SetupError(`unknown step "${step}": ${Object.keys(STEPS).join(', ')}`);
  }
  const { config, root, baseRef, mergeBase } = loadConfig(process.cwd(), {
    base: values.base,
    head: values.head,
  });
  const body = values['pr-body'] && resolve(values['pr-body']);
  process.chdir(root);
  const checkedOut = gitOutput(root, ['rev-parse', 'HEAD']).trim();
  const head = values.head ?? checkedOut;
  const other = head === checkedOut ? undefined : head;
  const { changes, untracked } = changed(mergeBase, values.head && head);
  const paths = changes.map(({ path }) => path);
  const precheck = precheckMoney(mergeBase, values.head);
  const moneyPaths = [
    ...new Set([...matching(paths, config.moneyPaths, words), ...precheck.paths]),
  ];
  const manifest = existsSync('package.json')
    ? JSON.parse(readFileSync('package.json', 'utf8'))
    : {};
  const context = {
    config,
    root,
    baseRef,
    mergeBase,
    changes,
    paths,
    untracked,
    moneyPaths,
    body,
    head,
    scripts: manifest.scripts ?? {},
    isStatic: values.static,
    isPipeline: Boolean(process.env.CI),
    allowLocked: values['allow-locked'] && process.env.SDLC_ALLOW_LOCKED === '1',
  };
  const runners = {
    generated,
    locked,
    gitleaks,
    circular: (ctx) =>
      script('check:boundaries', {
        ...ctx,
        isStatic: Boolean(other) || (ctx.isStatic && ctx.isPipeline),
      }),
    commitlint: (ctx) =>
      script('commitlint', ctx, ['commitlint', '--from', mergeBase, '--to', 'HEAD']),
    verify: (ctx) => script('verify', ctx),
    template,
    video,
    'review-verdict': reviewVerdict,
    'review-record': reviewRecord,
    'verify-stamp': verifyStamp,
    ci: ciStatus,
  };
  const names = [
    ...STEPS[step],
    ...(values.verdict ? ['review-verdict'] : []),
    ...(values.reviewed ? ['review-record'] : []),
  ];
  const checks = [
    ...[...new Set(names)].map((name) => runners[name](context)),
    ...(precheck.failure ? [precheck.failure] : []),
  ];
  const verifier = resolveRole(config, 'verifier', { money: moneyPaths.length > 0 });
  return {
    step,
    pass: checks.every((check) => check.pass),
    base: baseRef,
    checks,
    moneyPaths,
    verifier: { provider: verifier.provider, model: verifier.model },
  };
};

try {
  const report = run();
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exitCode = report.pass ? 0 : 1;
} catch (error) {
  process.stdout.write(`${JSON.stringify({ pass: false, error: error.message })}\n`);
  process.exitCode = 2;
}
