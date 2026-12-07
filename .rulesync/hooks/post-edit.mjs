#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { extractFilePath, readPayload } from './_shared.mjs';
import { owningStandards, toRepoPath } from './_standards.mjs';

const CAP_LINES = 40;
const CAP_CHARS = 2000;

const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();

function bin(name) {
  const local = join(root, 'node_modules/.bin', name);
  return existsSync(local) ? local : name;
}

function cap(text) {
  const out = text.split('\n').slice(0, CAP_LINES).join('\n').slice(0, CAP_CHARS);
  return out.length < text.length ? `${out}\n... (truncated)` : out;
}

const isLinted = (path) =>
  /\.(ts|tsx)$/.test(path) &&
  !path.endsWith('d.ts') &&
  !path.includes('/templates/') &&
  !path.includes('/generated/');

function lintErrors(path) {
  spawnSync(bin('oxfmt'), [path], { stdio: 'pipe' });
  try {
    execFileSync(bin('oxlint'), [path], { stdio: 'pipe' });
    return '';
  } catch (e) {
    const output = (e.stdout?.toString() ?? '') + (e.stderr?.toString() ?? '');
    return /error/i.test(output) ? output : '';
  }
}

const filePath = extractFilePath(readPayload());
if (!filePath) {
  process.exit(0);
}

const standards = owningStandards(root, filePath);
const owner =
  standards.length > 0
    ? `Owning standard for ${toRepoPath(root, filePath)}: ${standards.join(', ')}.`
    : '';

const errors = isLinted(filePath) ? lintErrors(filePath) : '';
if (errors) {
  process.stderr.write(
    `oxlint reported an error after editing ${filePath}:\n${cap(errors)}${owner ? `\n${owner}\n` : ''}`,
  );
  process.exit(2);
}

if (owner) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: owner },
    }),
  );
}
process.exit(0);
