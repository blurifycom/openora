#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../..');
const BASE_REF = process.env['VERIFY_BASE_REF'] ?? 'origin/dev';
const BUN = join(repoRoot, 'node_modules/.bin/bun');
const CORE = 'packages/core';
const LINTABLE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const FORMATTABLE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|json|jsonc|md|mdx|css|ya?ml)$/;
const UNIT_RELATABLE = /\.(?:ts|tsx|mts|cts)$/;

const git = (...gitArgs: string[]): string => {
  const result = spawnSync('git', gitArgs, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 1e8 });
  if (result.status !== 0) {
    throw new Error(`git ${gitArgs.join(' ')} failed: ${result.stderr.trim()}`);
  }
  return result.stdout;
};

const lines = (output: string) => output.split('\n').filter(Boolean);

function mergeBase(): string | null {
  const result = spawnSync('git', ['merge-base', BASE_REF, 'HEAD'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  return result.status === 0 ? result.stdout.trim() : null;
}

function changedFiles(base: string): string[] {
  const files = new Set([
    ...lines(git('diff', '--name-only', '--diff-filter=ACMR', base)),
    ...lines(git('ls-files', '--others', '--exclude-standard')),
  ]);
  return [...files].filter((file) => existsSync(join(repoRoot, file))).sort();
}

type Step = { name: string; command: string; args: string[]; cwd?: string };

function run(step: Step): boolean {
  console.log(`\n[verify:changed] ${step.name}`);
  const result = spawnSync(step.command, step.args, {
    cwd: step.cwd ?? repoRoot,
    stdio: 'inherit',
  });
  return result.status === 0;
}

const WORKSPACE = /^(?:apps|packages)\/[^/]+\//;

function stepsFor(files: string[], base: string): Step[] {
  const lintable = files.filter((file) => LINTABLE.test(file));
  const formattable = files.filter((file) => FORMATTABLE.test(file));
  const core = files.filter((file) => file.startsWith(`${CORE}/`));
  const coreSources = core
    .filter((file) => UNIT_RELATABLE.test(file))
    .map((file) => relative(CORE, file));
  const cruisable = lintable.filter((file) => /^(?:apps|packages)\//.test(file));
  const steps: Step[] = [];
  if (lintable.length > 0) {
    steps.push({ name: 'bun lint', command: BUN, args: ['lint', ...lintable] });
  }
  if (formattable.length > 0) {
    steps.push({
      name: 'bun fmt --check',
      command: BUN,
      args: ['fmt', '--check', '--no-error-on-unmatched-pattern', ...formattable],
    });
  }
  if (files.some((file) => WORKSPACE.test(file))) {
    steps.push({
      name: 'check:types (changed packages and their dependents)',
      command: 'pnpm',
      args: [
        'exec',
        'turbo',
        'run',
        'check:types',
        `--filter=...[${base}]`,
        '--output-logs=errors-only',
      ],
    });
  }
  if (coreSources.length > 0) {
    steps.push({
      name: 'vitest related (core unit)',
      command: 'pnpm',
      args: ['exec', 'vitest', 'related', '--run', '--passWithNoTests', ...coreSources],
      cwd: join(repoRoot, CORE),
    });
  }
  steps.push({ name: 'check:shape', command: 'pnpm', args: ['check:shape'] });
  steps.push({ name: 'check:hygiene', command: 'pnpm', args: ['check:hygiene'] });
  if (cruisable.length > 0) {
    steps.push({
      name: 'depcruise (touched files)',
      command: 'pnpm',
      args: ['exec', 'depcruise', '--config', '.dependency-cruiser.cjs', ...cruisable],
    });
  }
  return steps;
}

function main(): void {
  const base = mergeBase();
  if (base === null) {
    console.error(
      `[verify:changed] no merge-base with ${BASE_REF}. Run \`git fetch origin dev\`, or set VERIFY_BASE_REF to a ref you have.`,
    );
    process.exitCode = 1;
    return;
  }
  const files = changedFiles(base);
  console.log(`[verify:changed] ${files.length} file(s) changed vs merge-base with ${BASE_REF}`);
  if (files.length === 0) {
    return;
  }
  const failed = stepsFor(files, base)
    .filter((step) => !run(step))
    .map((step) => step.name);
  console.log(
    '\n[verify:changed] not covered: integration tests of other modules, typechecks of tools/ scripts, drift, full build',
  );
  if (failed.length > 0) {
    console.error(`[verify:changed] failed: ${failed.join(', ')}`);
    process.exitCode = 1;
    return;
  }
  console.log('[verify:changed] ok');
}

main();
