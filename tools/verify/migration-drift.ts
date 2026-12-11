#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../..');
const DRIZZLE_OUTPUT = ':(glob)packages/core/src/**/drizzle/**';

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
  process.exit(1);
}

const status = spawnSync('git', ['status', '--porcelain', '--', DRIZZLE_OUTPUT], {
  cwd: repoRoot,
  encoding: 'utf8',
});
const drift = status.stdout.trim();
if (status.status !== 0 || drift !== '') {
  console.error(drift || status.stderr);
  console.error(
    '[migration-drift] a Drizzle schema change has no committed migration. Commit the files `pnpm gen:drizzle` wrote above.',
  );
  process.exit(1);
}
console.log('[migration-drift] ok: migrations match the Drizzle schemas');
