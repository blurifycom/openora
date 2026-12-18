#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const rootFlag = args.indexOf('--root');
const repoRoot =
  rootFlag === -1
    ? join(dirname(fileURLToPath(import.meta.url)), '../..')
    : (args[rootFlag + 1] ?? '.');
const DRIZZLE_OUTPUT = ':(glob)packages/core/src/**/drizzle/**';

const git = (gitArgs: string[]) =>
  spawnSync('git', gitArgs, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 1e8 });

const drizzleFiles = (): string[] =>
  git(['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', DRIZZLE_OUTPUT])
    .stdout.split('\0')
    .filter((file) => file !== '' && existsSync(join(repoRoot, file)));

const before = new Map(
  drizzleFiles().map((file) => [file, readFileSync(join(repoRoot, file))] as const),
);

function restoreDrizzleOutput(): void {
  for (const file of drizzleFiles()) {
    if (!before.has(file)) {
      rmSync(join(repoRoot, file));
    }
  }
  for (const [file, contents] of before) {
    const path = join(repoRoot, file);
    if (!existsSync(path) || !readFileSync(path).equals(contents)) {
      writeFileSync(path, contents);
    }
  }
}

function detectDrift(): number {
  const generate = spawnSync('pnpm', ['-F', '@openora/core', 'gen:drizzle'], {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 1e8,
  });
  if (generate.status !== 0) {
    console.error(generate.stdout, generate.stderr);
    console.error(
      '[migration-drift] drizzle-kit generate failed. An ambiguous rename needs an interactive `pnpm gen:drizzle` in a terminal.',
    );
    return 1;
  }
  const status = git(['status', '--porcelain', '--', DRIZZLE_OUTPUT]);
  const drift = status.stdout.trim();
  if (status.status !== 0 || drift !== '') {
    console.error(drift || status.stderr);
    console.error(
      '[migration-drift] a Drizzle schema change has no committed migration. Run `pnpm gen:drizzle` and commit the files listed above.',
    );
    return 1;
  }
  console.log('[migration-drift] ok: migrations match the Drizzle schemas');
  return 0;
}

try {
  process.exitCode = detectDrift();
} finally {
  restoreDrizzleOutput();
}
