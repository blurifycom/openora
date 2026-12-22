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

const ROUTE_DEFAULTS = ['none', 'admin'];
const values =
  generator === 'route' && rest.length >= 4
    ? [...rest, ...ROUTE_DEFAULTS.slice(rest.length - 4)]
    : rest;
const args = ['gen', generator, ...(values.length > 0 ? ['--args', ...values] : [])];
const unattendedRoute = generator === 'route' && rest.length >= 4;
const result = spawnSync('turbo', args, {
  stdio: unattendedRoute ? 'pipe' : 'inherit',
  encoding: 'utf8',
});
const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
process.stdout.write(output);
const failed = unattendedRoute && !output.includes('Success!');
process.exit(failed ? 1 : (result.status ?? 1));
