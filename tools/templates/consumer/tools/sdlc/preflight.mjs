#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const TRUST_STEP =
  'Codex is waiting for hook review: open codex, run /hooks, trust the new or changed hooks, then rerun.';

export const preflight = (runtime) => {
  if (runtime !== 'codex') {
    return undefined;
  }
  const child = spawnSync('codex', ['exec', '--sandbox', 'read-only', 'reply OK'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: Number(process.env.SDLC_PREFLIGHT_TIMEOUT_MS ?? 60_000),
  });
  if (child.error?.code === 'ETIMEDOUT') {
    return TRUST_STEP;
  }
  if (child.status !== 0) {
    return `codex exec failed: ${child.error?.message ?? child.stderr.trim().split('\n').at(-1)}`;
  }
  return undefined;
};

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { runtime: { type: 'string' } } });
  if (!['claude', 'codex', 'opencode'].includes(values.runtime)) {
    process.stderr.write(`preflight: unknown runtime "${values.runtime}"\n`);
    process.exit(2);
  }
  const problem = preflight(values.runtime);
  if (problem) {
    process.stderr.write(`${problem}\n`);
    process.exit(2);
  }
}
