#!/usr/bin/env node
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { deny, extractCommand, extractFilePath, readPayload } from './_shared.mjs';

const GENERATED = [
  { test: /^AGENTS\.md$/, source: 'rulesync' },
  { test: /^CLAUDE\.md$/, source: 'rulesync' },
  { test: /^\.mcp\.json$/, source: 'rulesync' },
  { test: /^\.codex\/config\.toml$/, source: 'rulesync' },
  { test: /^\.claude\/(?:agents|commands|skills)\//, source: 'rulesync' },
  { test: /^\.agents\//, source: 'rulesync' },
  { test: /^docs\/catalog\.json$/, source: 'catalog' },
  {
    test: /^packages\/core\/src\/(?:.+\/)?drizzle\/migrations\/(?:meta\/)?[^/]+\.(?:sql|json)$/,
    source: 'drizzle',
  },
];

const FIX = {
  rulesync:
    'Edit the source under .rulesync/ instead (rules/, subagents/, commands/, skills/, mcp.json), then run `pnpm gen:agents`.',
  catalog: 'Edit the module contract, schema or plugin it is read from, then run `pnpm regen`.',
  drizzle:
    'Edit the module `schema/index.ts`, then generate the migration with `pnpm gen:drizzle` (ADR-0027).',
};

const root = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();

const toRepoPath = (path, cwd) => {
  const absolute = isAbsolute(path) ? path : resolve(cwd, path);
  return relative(root, absolute).split(sep).join('/');
};

const generatedBy = (repoPath) => GENERATED.find((entry) => entry.test.test(repoPath));

const HEREDOC = /<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n\s*\2(?=\n|$)/g;
const REDIRECT = /(?:^|[^<>&\d])\d?>>?\|?\s*(['"]?)([^\s'";|&<>()]+)\1/g;
const SEGMENT = /&&|\|\||[;|\n(){}`]|\$\(/;
const SED_IN_PLACE = /^(?:\S*\/)?g?sed\s(?:.*\s)?(?:-[a-zA-Z]*i\S*|--in-place\S*)(?:\s|$)/;
const TEE = /^(?:\S*\/)?tee\s/;

const QUOTED = /(>>?\|?\s*)?(['"])(?:(?!\2)[\s\S])*\2/g;
const WORD = /'[^']*'|"[^"]*"|\S+/g;
const SED_SCRIPT_FLAGS = new Set(['-e', '-f', '--expression', '--file']);

const unquote = (word) => word.replace(/^(['"])([\s\S]*)\1$/, '$2');

const maskQuotedText = (text) =>
  text.replace(QUOTED, (match, redirect) => (redirect ? match : "''"));

const words = (segment) => segment.trim().match(WORD) ?? [];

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

const writtenPaths = (command) => {
  const flat = command.replace(/\\\r?\n/g, ' ').replace(HEREDOC, '$3');
  const redirected = [...maskQuotedText(flat).matchAll(REDIRECT)]
    .map((match) => match[2])
    .filter((target) => target && !target.startsWith('/dev/'));
  const edited = flat
    .split(SEGMENT)
    .map((segment) => segment.trim())
    .flatMap((segment) => {
      if (SED_IN_PLACE.test(segment)) {
        return sedTargets(segment);
      }
      return TEE.test(segment) ? teeTargets(segment) : [];
    });
  return [...redirected, ...edited];
};

const refuse = (repoPath, entry) =>
  deny(`Blocked: ${repoPath} is generated, never written by hand. ${FIX[entry.source]}`);

const payload = readPayload();
const cwd = payload.cwd ?? root;
const filePath = extractFilePath(payload);
const command = extractCommand(payload);
const targets = filePath ? [filePath] : command ? writtenPaths(command) : [];

for (const target of targets) {
  const repoPath = toRepoPath(target, cwd);
  const entry = generatedBy(repoPath);
  if (entry) {
    refuse(repoPath, entry);
  }
}

process.exit(0);
