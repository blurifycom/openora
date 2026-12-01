#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { deny, extractCommand, readPayload } from './_shared.mjs';

const SHARED = /^(?:main|master|dev|develop|stage|staging|prod|production)$/;
const CREATE_FLAGS = {
  worktree: ['-b', '-B'],
  checkout: ['-b', '-B', '--orphan'],
  switch: ['-c', '-C', '--create', '--force-create', '--orphan'],
};
const BRANCH_LIST_FLAGS =
  /^-(?:[dDmMcCalrv]|-(?:delete|move|copy|list|all|remotes|contains|merged|no-merged|show-current|edit-description|set-upstream-to|unset-upstream)\b)/;
const SHELL_EXPANSION = /[$`(]/;
const HEREDOC = /<<-?\s*(['"]?)([\w-]+)\1[^\n]*\n[\s\S]*?\n\s*\2[ \t]*(?=\n|$)/g;
const SEPARATORS = new Set([';', '&&', '||', '|', '&']);

const git = (cwd, ...args) => {
  try {
    return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
  } catch {
    return '';
  }
};

const home = (path) => path.replace(/^~(?=\/|$)/, process.env.HOME ?? '~');

const real = (path) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

const words = (command) =>
  [
    ...command
      .replace(HEREDOC, '')
      .matchAll(/'([^']*)'|"((?:[^"\\]|\\.)*)"|(&&|\|\||[;|&\n])|([^\s'";|&]+)/g),
  ].map(([, single, double, separator, bare]) =>
    separator ? (separator === '\n' ? ';' : separator) : (single ?? double ?? bare),
  );

const gitCalls = (command, cwd) => {
  const calls = [];
  let segment = [];
  let dir = cwd;
  for (const word of [...words(command), ';']) {
    if (!SEPARATORS.has(word)) {
      segment.push(word);
      continue;
    }
    const [head, ...rest] = segment.slice(
      Math.max(
        segment.findIndex((part) => !/^\w+=/.test(part)),
        0,
      ),
    );
    if (head === 'cd' && rest[0]) {
      dir = resolve(dir, home(rest[0]));
    } else if (head === 'git') {
      let args = rest;
      let gitDir = dir;
      while (['-C', '-c'].includes(args[0]) && args[1]) {
        gitDir = args[0] === '-C' ? resolve(gitDir, home(args[1])) : gitDir;
        args = args.slice(2);
      }
      calls.push({ args, dir: gitDir });
    }
    segment = [];
  }
  return calls;
};

const exists = (dir, name) =>
  git(dir, 'rev-parse', '--verify', '--quiet', `refs/heads/${name}`) !== '';

const positionals = (args, valued) => {
  const found = [];
  for (let index = 0; index < args.length; index += 1) {
    if (valued.includes(args[index])) {
      index += 1;
    } else if (args[index] === '--') {
      found.push(...args.slice(index + 1));
      break;
    } else if (!args[index].startsWith('-')) {
      found.push(args[index]);
    }
  }
  return found;
};

const newBranches = ([sub, ...rest], dir) => {
  if (sub === 'branch') {
    if (['-m', '-M'].includes(rest[0])) {
      return positionals(rest.slice(1), []).slice(-1);
    }
    if (rest.some((word) => BRANCH_LIST_FLAGS.test(word))) {
      return [];
    }
    return positionals(rest, ['-t', '--track', '-u']).slice(0, 1);
  }
  const args = sub === 'worktree' && rest[0] === 'add' ? rest.slice(1) : rest;
  const flags = CREATE_FLAGS[sub] ?? [];
  const letters = flags.filter((flag) => /^-\w$/.test(flag)).map((flag) => flag[1]);
  const named = args.flatMap((word, index) => {
    if (flags.includes(word) || (/^-[a-zA-Z]+$/.test(word) && letters.includes(word.at(-1)))) {
      return args[index + 1] ? [args[index + 1]] : [];
    }
    const attached = letters.find((letter) => word.startsWith(`-${letter}`) && word.length > 2);
    return attached ? [word.slice(2)] : [];
  });
  if (named.length > 0 || sub !== 'worktree' || rest[0] !== 'add') {
    return named;
  }
  if (args.some((word) => ['-d', '--detach'].includes(word))) {
    return [];
  }
  const paths = positionals(args, ['--reason']);
  const name = paths.length === 1 ? basename(paths[0]) : undefined;
  return name && !exists(dir, name) ? [name] : [];
};

const branchPattern = (dir) => {
  const root = git(dir, 'rev-parse', '--show-toplevel');
  let pattern;
  try {
    pattern = JSON.parse(readFileSync(join(root, '.rulesync', 'sync.json'), 'utf8')).branchPattern;
  } catch {
    return undefined;
  }
  if (typeof pattern !== 'string' || !pattern) {
    return undefined;
  }
  try {
    return new RegExp(pattern);
  } catch {
    process.stderr.write(
      `guard-branch: branchPattern in .rulesync/sync.json is not a valid regex\n`,
    );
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
      return real(resolve(dir, home(word)));
    }
  }
  return undefined;
};

const insideTarget = (target, path) => {
  let parent = dirname(path);
  while (!existsSync(parent)) {
    parent = dirname(parent);
  }
  const resolved = real(parent);
  return resolved === target || resolved.startsWith(`${target}/`);
};

const absent = (path) => {
  try {
    lstatSync(path);
    return false;
  } catch {
    return true;
  }
};

const copyIncluded = (target) => {
  const [main, ...linked] = git(target, 'worktree', 'list', '--porcelain')
    .split('\n')
    .filter((line) => line.startsWith('worktree '))
    .map((line) => real(line.slice('worktree '.length)));
  if (!main || !linked.includes(target) || !existsSync(join(main, '.worktreeinclude'))) {
    return [];
  }
  const files = git(
    main,
    'ls-files',
    '-z',
    '--others',
    '--ignored',
    '--exclude-from=.worktreeinclude',
  )
    .split('\0')
    .filter(Boolean);
  const copied = [];
  for (const file of files) {
    const from = join(main, file);
    const to = join(target, file);
    try {
      if (!statSync(from).isFile() || !absent(to) || !insideTarget(target, to)) {
        continue;
      }
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(from, to, constants.COPYFILE_EXCL);
      copied.push(file);
    } catch {
      continue;
    }
  }
  return copied;
};

const payload = readPayload();
const calls = gitCalls(extractCommand(payload), payload.cwd ?? process.cwd());

if (process.argv.includes('--post')) {
  const copied = calls
    .map(({ args, dir }) =>
      args[0] === 'worktree' && args[1] === 'add' ? worktreePath(args, dir) : undefined,
    )
    .filter((target) => target && existsSync(target))
    .flatMap((target) => copyIncluded(target));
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
  const names = newBranches(args, dir).filter(
    (name) => !SHARED.test(name) && !SHELL_EXPANSION.test(name),
  );
  const pattern = names.length > 0 ? branchPattern(dir) : undefined;
  const bad = pattern && names.find((name) => !pattern.test(name));
  if (bad) {
    deny(
      `Blocked: branch "${bad}" does not match this repository's branch rule (${pattern.source}), so the forge rejects it on push. Pick a name that matches (docs/agents/forge.md).`,
    );
  }
}
process.exit(0);
