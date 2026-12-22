#!/usr/bin/env node
import { spawnSync } from 'node:child_process';

const [, , generator, ...rest] = process.argv;

if (!generator) {
  console.error('Usage: pnpm gen <generator> [args...]');
  console.error(
    'Generators: module route use-case plugin adapter config event job-worker adr service app',
  );
  console.error('Run `pnpm exec turbo gen` to list them interactively.');
  process.exit(1);
}

const flatRoute = generator === 'route' && rest.length === 4;
const values = flatRoute ? [...rest, 'none'] : rest;
const args = ['gen', generator, ...(values.length > 0 ? ['--args', ...values] : [])];
const result = spawnSync('turbo', args, { stdio: 'inherit' });
process.exit(result.status ?? 1);
