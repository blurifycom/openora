#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { deny, extractCommand, extractFilePaths, projectRoot, readPayload } from './_shared.mjs';

const GENERATED = [
  { test: /^AGENTS\.md$/, source: 'rulesync' },
  { test: /^CLAUDE\.md$/, source: 'rulesync' },
  { test: /^\.mcp\.json$/, source: 'rulesync' },
  { test: /^\.codex\/config\.toml$/, source: 'rulesync' },
  { test: /^\.claude\/(?:agents|commands|skills)\//, source: 'rulesync' },
  { test: /^\.agents\//, source: 'rulesync' },
  { test: /^docs\/catalog\.json$/, source: 'catalog' },
  {
    test: /^packages\/core\/src\/(?:.+\/)?drizzle\/migrations\/meta\/[^/]+\.json$/,
    source: 'drizzle',
  },
  {
    test: /^packages\/core\/src\/(?:.+\/)?drizzle\/migrations\/[^/]+\.sql$/,
    source: 'migration',
    applies: (repoPath) => isTracked(repoPath),
  },
];

const FIX = {
  rulesync:
    'Edit the source under .rulesync/ instead (rules/, subagents/, commands/, skills/, mcp.json), then run `pnpm gen:agents`.',
  catalog: 'Edit the module contract, schema or plugin it is read from, then run `pnpm regen`.',
  drizzle:
    'Edit the module `schema/index.ts`, then generate the migration with `pnpm gen:drizzle` (ADR-0027).',
  migration:
    'A committed migration is applied and hashed. Change the schema and run `pnpm gen:drizzle`, or add a data migration as a new custom migration per docs/standards/database.md.',
};

const root = projectRoot();

const toRepoPath = (path, cwd) => {
  const absolute = isAbsolute(path) ? path : resolve(cwd, path);
  return relative(root, absolute).split(sep).join('/');
};

const isTracked = (repoPath) =>
  spawnSync('git', ['ls-files', '--error-unmatch', '--', repoPath], { cwd: root, stdio: 'ignore' })
    .status === 0;

const generatedBy = (repoPath) =>
  GENERATED.find((entry) => entry.test.test(repoPath) && (entry.applies?.(repoPath) ?? true));

const HEREDOC = /<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n\s*\2(?=\n|$)/g;
const REDIRECT = /(?:^|[^<>&\d])\d?>>?\|?\s*(['"]?)([^\s'";|&<>()]+)\1/g;
const SEPARATOR = /^(?:&&|\|\||\$\(|[;|\n(){}`])/;
const SED_IN_PLACE = /^(?:\S*\/)?g?sed\s(?:.*\s)?(?:-[a-zA-Z]*i\S*|--in-place\S*)(?:\s|$)/;
const TEE = /^(?:\S*\/)?tee\s/;
const COPY = /^(?:\S*\/)?(?:cp|mv|install)\s/;
const CD = /^cd\s+(['"]?)([^\s'"]+)\1$/;

const QUOTED = /(>>?\|?\s*)?(['"])(?:(?!\2)[\s\S])*\2/g;
const WORD = /'[^']*'|"[^"]*"|\S+/g;
const SED_SCRIPT_FLAGS = new Set(['-e', '-f', '--expression', '--file']);

const unquote = (word) => word.replace(/^(['"])([\s\S]*)\1$/, '$2');

const maskQuotedText = (text) =>
  text.replace(QUOTED, (match, redirect) => (redirect ? match : "''"));

const words = (segment) => segment.trim().match(WORD) ?? [];

const segments = (text) => {
  const parts = [];
  let current = '';
  let quote = null;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote) {
      quote = char === quote ? null : quote;
      current += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      current += char;
      continue;
    }
    const separator = text.slice(index).match(SEPARATOR);
    if (separator) {
      parts.push(current);
      current = '';
      index += separator[0].length - 1;
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter(Boolean);
};

const copyTargets = (segment) => {
  const operands = words(segment)
    .slice(1)
    .filter((word) => !word.startsWith('-'))
    .map(unquote);
  return operands.length > 1 ? operands.slice(-1) : [];
};

const teeTargets = (segment) =>
  words(segment)
    .slice(1)
    .filter((word) => !word.startsWith('-'))
    .map(unquote);

const sedTargets = (segment) => {
  const args = words(segment).slice(1);
  const files = [];
  let scriptGiven = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (SED_SCRIPT_FLAGS.has(arg)) {
      scriptGiven = true;
      index += 1;
    } else if (!arg.startsWith('-')) {
      files.push(unquote(arg));
    }
  }
  return scriptGiven ? files : files.slice(1);
};

const editedPaths = (segment) => {
  if (SED_IN_PLACE.test(segment)) {
    return sedTargets(segment);
  }
  if (COPY.test(segment)) {
    return copyTargets(segment);
  }
  return TEE.test(segment) ? teeTargets(segment) : [];
};

const expandVariables = (target) =>
  target.replace(/\$\{?(\w+)\}?/g, (match, name) => process.env[name] ?? match);

const cdTarget = (cwd, target) => {
  const expanded = expandVariables(target).replace(/^~(?=\/|$)/, process.env.HOME ?? '~');
  return /[$`~]/.test(expanded) ? cwd : resolve(cwd, expanded);
};

const writtenPaths = (command, startCwd) => {
  const flat = command.replace(/\\\r?\n/g, ' ').replace(HEREDOC, '$3');
  let cwd = startCwd;
  return segments(flat).flatMap((segment) => {
    const cd = CD.exec(segment);
    if (cd) {
      cwd = cdTarget(cwd, cd[2]);
      return [];
    }
    const redirected = [...maskQuotedText(segment).matchAll(REDIRECT)]
      .map((match) => match[2])
      .filter((target) => target && !target.startsWith('/dev/'));
    return [...redirected, ...editedPaths(segment)].map((path) => toRepoPath(path, cwd));
  });
};

const refuse = (repoPath, entry) =>
  deny(`Blocked: ${repoPath} is generated, never written by hand. ${FIX[entry.source]}`);

const payload = readPayload();
const cwd = payload.cwd ?? root;
const filePaths = extractFilePaths(payload);
const command = extractCommand(payload);
const targets =
  filePaths.length > 0
    ? filePaths.map((path) => toRepoPath(path, cwd))
    : command
      ? writtenPaths(command, cwd)
      : [];

for (const repoPath of targets) {
  const entry = generatedBy(repoPath);
  if (entry) {
    refuse(repoPath, entry);
  }
}

process.exit(0);
