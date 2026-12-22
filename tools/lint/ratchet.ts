#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { type Baseline, enforceBaseline, sortBaseline } from './_numeric-baseline.js';
import { countIndexDeclarations, declaredExports } from './_structure.js';

const toolRoot = join(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const rootFlag = args.indexOf('--root');
const repoRoot = rootFlag === -1 ? toolRoot : (args[rootFlag + 1] ?? toolRoot);
const CORE_SRC = 'packages/core/src';
const MIGRATE_ENTRY_POINT = 'migrate';
const SCANNED_DIRS = ['packages', 'apps', 'tools'];

const FUNCTION_RULES = ['max-lines-per-function', 'max-params', 'max-depth'] as const;

const maxLines = (max: number) => ['error', { max, skipBlankLines: true }];

const ratchetConfig = {
  plugins: ['eslint'],
  categories: { correctness: 'off' },
  rules: {
    'eslint/max-lines': maxLines(600),
    'eslint/max-lines-per-function': maxLines(80),
  },
  overrides: [
    {
      files: [`**/${CORE_SRC}/**`],
      rules: {
        'eslint/max-params': ['error', { max: 4 }],
        'eslint/max-depth': ['error', { max: 3 }],
      },
    },
    { files: ['**/plugin.ts'], rules: { 'eslint/max-lines': maxLines(400) } },
    {
      files: [`**/${CORE_SRC}/contracts/schemas/**/*.ts`],
      rules: { 'eslint/max-lines': maxLines(500) },
    },
  ],
};

const IGNORED = [
  '**/__tests__/**',
  '**/*.test.*',
  '**/*.spec.*',
  '**/*.generated.*',
  '**/drizzle/**',
  '**/dist/**',
  '**/.next/**',
  '**/node_modules/**',
  'tools/templates/**',
];

type Diagnostic = {
  code: string;
  message: string;
  filename: string;
  labels: { span: { offset: number; length: number } }[];
};

function runOxlint(): Diagnostic[] {
  const dir = mkdtempSync(join(tmpdir(), 'ratchet-'));
  const config = join(dir, 'oxlintrc.json');
  writeFileSync(config, JSON.stringify(ratchetConfig));
  const bin = join(toolRoot, 'node_modules/.bin/oxlint');
  const result = spawnSync(
    bin,
    [
      '-c',
      config,
      '--disable-nested-config',
      '-f',
      'json',
      ...IGNORED.flatMap((pattern) => ['--ignore-pattern', pattern]),
      ...SCANNED_DIRS.filter((dir) => existsSync(join(repoRoot, dir))),
    ],
    { cwd: repoRoot, encoding: 'utf8', maxBuffer: 1e8 },
  );
  rmSync(dir, { recursive: true, force: true });
  if (result.error || (result.status !== 0 && result.status !== 1)) {
    throw new Error(`oxlint failed: ${result.error?.message ?? result.stderr}`);
  }
  return (JSON.parse(result.stdout) as { diagnostics: Diagnostic[] }).diagnostics;
}

const ruleOf = (code: string) => /\(([^)]+)\)/.exec(code)?.[1] ?? code;

const DISABLE_DIRECTIVE = /^\s*(?:eslint|oxlint)-disable(?:-next-line|-line)?(?![\w-])([\s\S]*)/;

const RATCHET_RULE =
  /\b(?:max-(?:lines|lines-per-function|params|depth)|no-(?:class|let|array-mutation|property-assignment))\b/;

function commentsOf(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const comments = new Map<number, string>();
  const visit = (node: ts.Node): void => {
    if (node.getChildCount() === 0) {
      for (const { pos, end } of [
        ...(ts.getLeadingCommentRanges(text, node.pos) ?? []),
        ...(ts.getTrailingCommentRanges(text, node.end) ?? []),
      ]) {
        comments.set(pos, text.slice(pos + 2, end).replace(/\*\/$/, ''));
      }
    }
    node.getChildren().forEach(visit);
  };
  visit(source);
  return [...comments.values()];
}

function countRatchetDisables(file: string, text: string): number {
  return commentsOf(file, text).filter((comment) => {
    const rules = DISABLE_DIRECTIVE.exec(comment)?.[1].split(' --')[0];
    return rules !== undefined && (rules.trim() === '' || RATCHET_RULE.test(rules));
  }).length;
}

function measureDisables(): Baseline {
  const files = globSync(`{${SCANNED_DIRS.join(',')}}/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}`, {
    cwd: repoRoot,
    exclude: IGNORED,
  });
  return Object.fromEntries(
    files
      .map((file) => [file, readFileSync(join(repoRoot, file), 'utf8')] as const)
      .filter(([, text]) => text.includes('lint-disable'))
      .map(([file, text]) => [file, countRatchetDisables(file, text)] as const)
      .filter(([, count]) => count > 0)
      .map(([file, count]) => [file, { 'no-ratchet-disable': count }]),
  );
}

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

const isScope = (node: ts.Node) => ts.isFunctionLike(node) || ts.isClassLike(node);

function qualifiedName(source: ts.SourceFile, start: number, end: number): string {
  const chain: string[] = [];
  const visit = (node: ts.Node) => {
    if (node.getStart(source) > start || node.end < end) {
      return;
    }
    if (isScope(node)) {
      chain.push(nameOf(node) ?? '<anonymous>');
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  return chain.length === 0 ? '<module>' : chain.join('.');
}

function measure(diagnostics: Diagnostic[]): Baseline {
  const sources = new Map<string, { text: string; file: ts.SourceFile }>();
  const sourceOf = (filename: string) => {
    const cached = sources.get(filename);
    if (cached) {
      return cached;
    }
    const text = readFileSync(join(repoRoot, filename), 'utf8');
    const entry = {
      text,
      file: ts.createSourceFile(filename, text, ts.ScriptTarget.Latest, true),
    };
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

function measureStructure(): Baseline {
  const measured: Baseline = {};
  const declaring = new Map<string, string[]>();
  const files = globSync(`${CORE_SRC}/**/*.{ts,tsx}`, { cwd: repoRoot, exclude: IGNORED });
  for (const file of files) {
    const source = ts.createSourceFile(
      file,
      readFileSync(join(repoRoot, file), 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );
    const declarations = countIndexDeclarations(file, source);
    if (declarations > 0) {
      measured[file] = { 'index-is-barrel': declarations };
    }
    for (const name of declaredExports(source)) {
      declaring.set(name, [...(declaring.get(name) ?? []), file]);
    }
  }
  for (const [name, owners] of declaring) {
    for (const file of owners.length > 1 && name !== MIGRATE_ENTRY_POINT ? owners : []) {
      (measured[file] ??= {})[`unique-export-name:${name}`] = 1;
    }
  }
  return measured;
}

function merge(...baselines: Baseline[]): Baseline {
  const merged: Baseline = {};
  for (const [file, entries] of baselines.flatMap(Object.entries<Record<string, number>>)) {
    merged[file] = { ...merged[file], ...entries };
  }
  return sortBaseline(merged);
}

const ADVICE: Record<string, string> = {
  'max-lines': 'split the file by use case into a group folder, one main export per file',
  'max-lines-per-function': 'extract the steps into named functions',
  'max-params': 'pass one input object instead of more than 4 parameters',
  'max-depth': 'return early or extract a function instead of nesting deeper than 3',
  'index-is-barrel':
    'move the declarations to a named file and re-export them; an index.ts in contract/ or router/ may also compose its groups',
  'no-ratchet-disable':
    'remove the lint disable comment and fix the code; the caps and the oss-functional rules have no per-file exception',
  'unique-export-name':
    'another file in packages/core/src already exports this name; import that one, or give this one a name of its own',
};

enforceBaseline({
  label: 'ratchet',
  root: repoRoot,
  baselineFile: 'tools/lint/ratchet-baseline.json',
  current: merge(measure(runOxlint()), measureStructure(), measureDisables()),
  flags: args,
  advice: (rule) => ADVICE[rule] ?? 'split it below the threshold',
});
