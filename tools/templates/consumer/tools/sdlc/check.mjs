#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs, stripVTControlCharacters } from 'node:util';

const MAX_LINES = 40;
const { values } = parseArgs({
  options: {
    base: { type: 'string' },
    static: { type: 'boolean', default: false },
    'allow-locked': { type: 'boolean', default: false },
  },
});

const git = (...args) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
const root = git('rev-parse', '--show-toplevel');
process.chdir(root);
const config = JSON.parse(readFileSync(join(root, '.rulesync', 'roles.json'), 'utf8'));
const base = values.base ?? `origin/${config.base}`;
const mergeBase = git('merge-base', base, 'HEAD');

const rows = (text) => text.split('\n').filter(Boolean);
const untracked = rows(git('ls-files', '--others', '--exclude-standard'));
const changes = [
  ...rows(git('diff', '--name-status', '--no-renames', mergeBase)).map((row) => {
    const [status, path] = row.split('\t');
    return { status, path };
  }),
  ...untracked.map((path) => ({ status: 'A', path })),
];
const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts ?? {};
const paths = changes.map(({ path }) => path);
const matching = (patterns) => {
  const expressions = patterns.map((pattern) => new RegExp(pattern, 'i'));
  return paths.filter((path) => expressions.some((expression) => expression.test(path)));
};

const result = (name, lines) => ({ name, pass: lines.length === 0, lines });

const run = (name, command, args) => {
  const child = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (child.status === 0) {
    return result(name, []);
  }
  const output = rows(
    stripVTControlCharacters(`${child.stdout ?? ''}\n${child.stderr ?? ''}`),
  ).slice(-MAX_LINES);
  return result(name, output.length > 0 ? output : [`${command} failed: ${child.error?.message}`]);
};

const gitleaks = () => {
  const scopes = [
    ...[['--log-opts', `${mergeBase}..HEAD`], ['--pre-commit'], ['--staged']].map((scope) => [
      'git',
      ...scope,
    ]),
    ...untracked.map(() => ['dir']),
  ];
  const targets = ['.', '.', '.', ...untracked];
  const lines = scopes.flatMap((scope, index) => {
    const child = spawnSync(
      'gitleaks',
      [
        ...scope,
        '--redact',
        '--no-banner',
        '--log-level',
        'error',
        '--report-format',
        'json',
        '--report-path',
        '-',
        targets[index],
      ],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    );
    if (child.status === 0) {
      return [];
    }
    if (child.error || !child.stdout?.trim().startsWith('[')) {
      return [`gitleaks did not run: ${child.error?.message ?? child.stderr.trim()}`];
    }
    return JSON.parse(child.stdout).map((leak) => `${leak.File}:${leak.StartLine} ${leak.RuleID}`);
  });
  return result('gitleaks', [...new Set(lines)]);
};

const generated = () =>
  result(
    'generated',
    changes
      .filter(
        ({ status, path }) => status !== 'A' && /\/drizzle\/.*(\.sql|_snapshot\.json)$/.test(path),
      )
      .map(
        ({ path }) => `${path}: an existing migration was edited or removed; generate a new one`,
      ),
  );

const locked = () => {
  const hits = matching(config.locked);
  return values['allow-locked']
    ? { name: 'locked', pass: true, lines: hits }
    : result(
        'locked',
        hits.map((path) => `${path}: locked path, a person has to ask for this change`),
      );
};

const checks = [
  generated(),
  locked(),
  gitleaks(),
  ...(scripts['check:boundaries'] ? [run('circular-deps', 'pnpm', ['check:boundaries'])] : []),
  ...(values.static ? [] : [run('verify', 'pnpm', ['verify'])]),
];

const moneyPaths = matching(config.moneyPaths);
const billing = process.env.SDLC_BILLING ?? config.billing;
if (!['subscription', 'api'].includes(billing)) {
  checks.push(result('billing', [`unknown billing "${billing}", use subscription or api`]));
}
const pass = checks.every((check) => check.pass);

process.stdout.write(
  `${JSON.stringify(
    {
      pass,
      base,
      checks,
      moneyPaths,
      verifier: config.roles.verifier[moneyPaths.length > 0 ? 'money' : billing],
    },
    null,
    2,
  )}\n`,
);
process.exitCode = pass ? 0 : 1;
