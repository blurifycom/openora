#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ts from 'typescript/ast';
import { API } from 'typescript/sync';

const toolRoot = join(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const update = args.includes('--update');
const acceptGrowth = args.includes('--accept-growth');
const rootFlag = args.indexOf('--root');
const repoRoot = rootFlag === -1 ? toolRoot : resolve(args[rootFlag + 1] ?? toolRoot);
const baselinePath = join(repoRoot, 'tools/lint/ratchet-baseline.json');
const SCANNED_DIR = 'packages/core/src';

const FUNCTION_RULES = ['max-lines-per-function', 'max-params', 'max-depth'] as const;

const maxLines = (max: number) => ['error', { max, skipBlankLines: true }];

const ratchetConfig = {
  plugins: ['eslint'],
  categories: { correctness: 'off' },
  rules: {
    'eslint/max-lines-per-function': maxLines(120),
    'eslint/max-params': ['error', { max: 4 }],
    'eslint/max-depth': ['error', { max: 3 }],
  },
  overrides: [
    { files: ['**/*.service.ts'], rules: { 'eslint/max-lines': maxLines(1200) } },
    { files: ['**/plugin.ts'], rules: { 'eslint/max-lines': maxLines(400) } },
    {
      files: ['**/router/**/*.ts', '**/*.router.ts'],
      rules: { 'eslint/max-lines': maxLines(600) },
    },
    {
      files: ['**/packages/core/src/contracts/schemas/*.ts'],
      rules: { 'eslint/max-lines': maxLines(500) },
    },
  ],
};

const IGNORED = ['**/__tests__/**', '**/*.test.ts', '**/*.spec.ts', '**/drizzle/**'];

type Diagnostic = {
  code: string;
  message: string;
  filename: string;
  labels: { span: { offset: number; length: number } }[];
};

type Baseline = Record<string, Record<string, number>>;

function runLint(): Diagnostic[] {
  const dir = mkdtempSync(join(tmpdir(), 'ratchet-'));
  const config = join(dir, 'oxlintrc.json');
  writeFileSync(config, JSON.stringify(ratchetConfig));
  const bin = join(toolRoot, 'node_modules/.bin/bun');
  const result = spawnSync(
    bin,
    [
      'lint',
      '-c',
      config,
      '--disable-nested-config',
      '-f',
      'json',
      ...IGNORED.flatMap((pattern) => ['--ignore-pattern', pattern]),
      SCANNED_DIR,
    ],
    { cwd: repoRoot, encoding: 'utf8', maxBuffer: 1e8 },
  );
  rmSync(dir, { recursive: true, force: true });
  if (result.error || (result.status !== 0 && result.status !== 1)) {
    throw new Error(`bun lint failed: ${result.error?.message ?? result.stderr}`);
  }
  return (JSON.parse(result.stdout) as { diagnostics: Diagnostic[] }).diagnostics;
}

const ruleOf = (code: string) => /\(([^)]+)\)/.exec(code)?.[1] ?? code;

const measuredValue = (message: string) => Number(/\((\d+)\)/.exec(message)?.[1] ?? Number.NaN);

function nameOf(node: ts.Node): string | undefined {
  if (ts.isConstructorDeclaration(node)) {
    return 'constructor';
  }
  if (
    (ts.isFunctionDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isClassDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node) ||
      ts.isFunctionExpression(node)) &&
    node.name
  ) {
    return node.name.getText();
  }
  const parent = node.parent;
  if (
    parent &&
    (ts.isVariableDeclaration(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isPropertyDeclaration(parent)) &&
    parent.initializer === node
  ) {
    return parent.name.getText();
  }
  if (parent && ts.isCallExpression(parent)) {
    return `${parent.expression.getText().replaceAll(/\s+/g, '')}()`;
  }
  return undefined;
}

const isScope = (node: ts.Node) => ts.isFunctionLike(node) || ts.isClassLikeDeclaration(node);

function qualifiedName(source: ts.SourceFile, start: number, end: number): string {
  const chain: string[] = [];
  const visit = (node: ts.Node) => {
    if (node.getStart(source) > start || node.end < end) {
      return;
    }
    if (isScope(node)) {
      chain.push(nameOf(node) ?? '<anonymous>');
    }
    node.forEachChild(visit);
  };
  source.forEachChild(visit);
  return chain.length === 0 ? '<module>' : chain.join('.');
}

function measure(diagnostics: Diagnostic[], api: API): Baseline {
  const sources = new Map<string, { text: string; file: ts.SourceFile }>();
  const sourceOf = (filename: string) => {
    const cached = sources.get(filename);
    if (cached) {
      return cached;
    }
    const path = join(repoRoot, filename);
    const text = readFileSync(path, 'utf8');
    const parsed = api.createSourceFile(path, text);
    const entry = { text, file: parsed.sourceFile };
    parsed.dispose();
    sources.set(filename, entry);
    return entry;
  };

  const measured: Baseline = {};
  const keyed = diagnostics
    .map((diagnostic) => {
      const rule = ruleOf(diagnostic.code);
      const value = measuredValue(diagnostic.message);
      if (!(FUNCTION_RULES as readonly string[]).includes(rule)) {
        return { file: diagnostic.filename, key: rule, value, offset: 0 };
      }
      const { text, file } = sourceOf(diagnostic.filename);
      const span = diagnostic.labels[0]?.span ?? { offset: 0, length: 0 };
      const bytes = Buffer.from(text, 'utf8');
      const start = bytes.subarray(0, span.offset).toString('utf8').length;
      const end = bytes.subarray(0, span.offset + span.length).toString('utf8').length;
      const key = `${rule}:${qualifiedName(file, start, end)}`;
      return { file: diagnostic.filename, key, value, offset: start };
    })
    .sort((a, b) => a.file.localeCompare(b.file) || a.offset - b.offset);

  const perFunction = new Map<string, number>();
  for (const { file, key, value } of keyed) {
    const entries = (measured[file] ??= {});
    if (key.startsWith('max-depth:') || !(key in entries)) {
      entries[key] = Math.max(entries[key] ?? 0, value);
      continue;
    }
    const seen = (perFunction.get(`${file}\0${key}`) ?? 1) + 1;
    perFunction.set(`${file}\0${key}`, seen);
    entries[`${key}#${seen}`] = value;
  }
  return sortBaseline(measured);
}

function sortBaseline(baseline: Baseline): Baseline {
  return Object.fromEntries(
    Object.keys(baseline)
      .sort()
      .map((file) => [
        file,
        Object.fromEntries(
          Object.entries(baseline[file] ?? {}).sort(([a], [b]) => a.localeCompare(b)),
        ),
      ]),
  );
}

type Failure = { isGrowth: boolean; text: string };

function compare(baseline: Baseline, current: Baseline): Failure[] {
  const failures: Failure[] = [];
  for (const [file, entries] of Object.entries(current)) {
    for (const [key, value] of Object.entries(entries)) {
      const allowed = baseline[file]?.[key];
      if (allowed === undefined) {
        failures.push({
          isGrowth: true,
          text: `new offender ${file} ${key} = ${value}; split it below the threshold`,
        });
      } else if (value > allowed) {
        failures.push({ isGrowth: true, text: `${file} ${key} grew from ${allowed} to ${value}` });
      }
    }
  }
  for (const [file, entries] of Object.entries(baseline)) {
    for (const key of Object.keys(entries)) {
      if (current[file]?.[key] === undefined) {
        failures.push({
          isGrowth: false,
          text: `stale entry ${file} ${key} is fixed; delete it from tools/lint/ratchet-baseline.json`,
        });
      }
    }
  }
  return failures;
}

function report(failures: Failure[]): void {
  for (const failure of failures) {
    console.error(`[ratchet] ${failure.text}`);
  }
}

function main(): void {
  const api = new API();
  const current = measure(runLint(), api);
  api.close();
  const count = Object.values(current).reduce(
    (sum, entries) => sum + Object.keys(entries).length,
    0,
  );
  const baseline: Baseline = existsSync(baselinePath)
    ? (JSON.parse(readFileSync(baselinePath, 'utf8')) as Baseline)
    : {};
  const failures = compare(baseline, current);
  if (update) {
    const growth = failures.filter((failure) => failure.isGrowth);
    if (growth.length > 0 && !acceptGrowth) {
      report(growth);
      console.error(
        '[ratchet] --update only lowers or drops entries. Split the code below the threshold, or pass --accept-growth to record the growth on purpose.',
      );
      process.exitCode = 1;
      return;
    }
    writeFileSync(baselinePath, `${JSON.stringify(current, null, 2)}\n`);
    console.log(`[ratchet] baseline rewritten: ${count} entries`);
    return;
  }
  if (failures.length > 0) {
    report(failures);
    console.error(
      `[ratchet] ${failures.length} failure(s). Thresholds: function 120 lines, 4 params, depth 3.`,
    );
    process.exitCode = 1;
    return;
  }
  console.log(`[ratchet] ok: ${count} baselined offenders, none new or grown`);
}

main();
