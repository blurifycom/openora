#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { deny, extractCommand, readPayload } from './_shared.mjs';

const SHARED = /^(?:main|master|dev|develop|stage|staging|prod|production)$/;
const CREATE_FLAGS = { worktree: ['-b', '-B'], checkout: ['-b', '-B'], switch: ['-c', '-C'] };
const SEPARATORS = new Set([';', '&&', '||', '|', '&']);

const git = (cwd, ...args) => {
  try {
    return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
  } catch {
    return '';
  }
};

const words = (command) =>
  [...command.matchAll(/'([^']*)'|"((?:[^"\\]|\\.)*)"|(&&|\|\||[;|&\n])|([^\s'";|&]+)/g)].map(
    ([, single, double, separator, bare]) =>
      separator ? (separator === '\n' ? ';' : separator) : (single ?? double ?? bare),
  );

const gitCalls = (command, cwd) => {
  const calls = [];
  let segment = [];
  for (const word of [...words(command), ';']) {
    if (!SEPARATORS.has(word)) {
      segment.push(word);
      continue;
    }
    if (segment[0] === 'git') {
      let args = segment.slice(1);
      let dir = cwd;
      while (args[0] === '-C' && args[1]) {
        dir = resolve(dir, args[1].replace(/^~(?=\/|$)/, process.env.HOME ?? '~'));
        args = args.slice(2);
      }
      calls.push({ args, dir });
    }
    segment = [];
  }
  return calls;
};

const newBranches = ([sub, ...rest]) => {
  if (sub === 'branch' && ['-m', '-M'].includes(rest[0])) {
    return rest
      .slice(1)
      .filter((word) => !word.startsWith('-'))
      .slice(-1);
  }
  const args = sub === 'worktree' && rest[0] === 'add' ? rest.slice(1) : rest;
  const flags = CREATE_FLAGS[sub] ?? [];
  return args.flatMap((word, index) =>
    flags.includes(word) && args[index + 1] ? [args[index + 1]] : [],
  );
};

const branchPattern = (dir) => {
  const root = git(dir, 'rev-parse', '--show-toplevel');
  try {
    const pattern = JSON.parse(
      readFileSync(join(root, '.rulesync', 'sync.json'), 'utf8'),
    ).branchPattern;
    return typeof pattern === 'string' && pattern ? new RegExp(pattern) : undefined;
  } catch {
    return undefined;
  }
};

const worktreePath = (args, dir) => {
  let skip = false;
  for (const word of args.slice(2)) {
    if (skip) {
      skip = false;
    } else if (['-b', '-B', '--reason'].includes(word)) {
      skip = true;
    } else if (!word.startsWith('-')) {
      return resolve(dir, word);
    }
  }
  return undefined;
};

const real = (path) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

const payload = readPayload();
const cwd = payload.cwd ?? process.cwd();
const calls = gitCalls(extractCommand(payload), cwd);

if (process.argv.includes('--post')) {
  const copied = [];
  for (const { args, dir } of calls) {
    const target =
      args[0] === 'worktree' && args[1] === 'add' ? worktreePath(args, dir) : undefined;
    if (!target || !existsSync(target)) {
      continue;
    }
    const [main] = git(target, 'worktree', 'list', '--porcelain')
      .split('\n')
      .filter((line) => line.startsWith('worktree '))
      .map((line) => line.slice('worktree '.length));
    if (!main || real(main) === real(target) || !existsSync(join(main, '.worktreeinclude'))) {
      continue;
    }
    const files = readFileSync(join(main, '.worktreeinclude'), 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'));
    for (const file of files) {
      const from = join(main, file);
      const to = join(target, file);
      if (existsSync(from) && !existsSync(to)) {
        mkdirSync(dirname(to), { recursive: true });
        copyFileSync(from, to);
        copied.push(file);
      }
    }
  }
  if (copied.length > 0) {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PostToolUse',
          additionalContext: `Copied from the main checkout into the new worktree (.worktreeinclude): ${copied.join(', ')}`,
        },
      }),
    );
  }
  process.exit(0);
}

for (const { args, dir } of calls) {
  const names = newBranches(args).filter((name) => !SHARED.test(name));
  const pattern = names.length > 0 ? branchPattern(dir) : undefined;
  const bad = pattern && names.find((name) => !pattern.test(name));
  if (bad) {
    deny(
      `Blocked: branch "${bad}" does not match this repository's branch rule (${pattern.source}), so the forge rejects it on push. Pick a name that matches (docs/agents/forge.md).`,
    );
  }
}
process.exit(0);
