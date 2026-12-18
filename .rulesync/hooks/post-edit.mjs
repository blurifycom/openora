#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { extractFilePaths, projectRoot, readPayload } from './_shared.mjs';
import { owningStandards, toRepoPath } from './_standards.mjs';

const CAP_LINES = 40;
const CAP_CHARS = 2000;

const root = projectRoot();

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

const ownerOf = (filePath) => {
  const standards = owningStandards(root, filePath);
  return standards.length > 0
    ? `Owning standard for ${toRepoPath(root, filePath)}: ${standards.join(', ')}.`
    : '';
};

const filePaths = extractFilePaths(readPayload());
const owners = [...new Set(filePaths.map(ownerOf).filter(Boolean))];

for (const filePath of filePaths.filter((path) => isLinted(path) && existsSync(path))) {
  const errors = lintErrors(filePath);
  if (errors) {
    const owner = ownerOf(filePath);
    process.stderr.write(
      `oxlint reported an error after editing ${filePath}:\n${cap(errors)}${owner ? `\n${owner}\n` : ''}`,
    );
    process.exit(2);
  }
}

if (owners.length > 0) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: owners.join('\n') },
    }),
  );
}
process.exit(0);
