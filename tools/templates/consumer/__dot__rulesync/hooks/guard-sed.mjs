#!/usr/bin/env node
// PreToolUse guard: BSD sed (macOS) takes the word after `-i` as the backup suffix, so
// `sed -i 's/a/b/' file` errors or edits the wrong file. Denied there unless the suffix is given:
// `sed -i '' ...` or `sed -i.bak ...`. GNU sed (Linux, or gnubin on a Mac) is left alone.

import { spawnSync } from 'node:child_process';
import { deny, extractCommand, readPayload, words } from './_shared.mjs';

const SEPARATORS = new Set([';', '&&', '||', '|', '&']);
// `sed` as a command word, also opening a subshell or a substitution: `(sed`, `x=$(sed`.
const SED_WORD = /^(?:\w+=)?[$({]*((?:\S*\/)?sed)$/;
const KEYWORDS = new Set(['do', 'then', 'else', 'if', 'elif', 'while', 'until', '!', '(', '{']);
// A call that runs another command: `sed` anywhere after one of these is a call of sed.
const WRAPPERS = new Set([
  'command',
  'env',
  'eval',
  'exec',
  'find',
  'nice',
  'nohup',
  'sudo',
  'time',
  'timeout',
  'xargs',
]);
const VALUED = new Set(['-e', '-f', '--expression', '--file']);
// `-i` or `-I` alone or bundled (`-Ei`, `-ni`): the next word is then the suffix.
const IN_PLACE = /^-[A-Za-z]*[iI]$/;

const sedCall = (seg, index) => {
  const binary = SED_WORD.exec(seg[index])?.[1];
  if (!binary) {
    return undefined;
  }
  const lead = seg.slice(0, index).filter((word) => !KEYWORDS.has(word) && !/^\w+=/.test(word));
  return lead.length === 0 || WRAPPERS.has(lead[0]) ? binary : undefined;
};

const lacksSuffix = (args) => {
  for (let index = 0; index < args.length && args[index] !== '--'; index += 1) {
    if (VALUED.has(args[index])) {
      index += 1;
    } else if (IN_PLACE.test(args[index])) {
      const next = args[index + 1];
      if (next !== '' && !next?.startsWith('.')) {
        return true;
      }
    }
  }
  return false;
};

// Only BSD sed rejects `--version`; a missing, slow or unrunnable sed fails open.
const isBsd = (binary) => {
  const { error, status } = spawnSync(binary, ['--version'], { stdio: 'ignore', timeout: 2000 });
  return !error && status !== 0;
};

const segments = [[]];
for (const word of words(extractCommand(readPayload()))) {
  if (SEPARATORS.has(word)) {
    segments.push([]);
  } else {
    segments.at(-1).push(word);
  }
}

const bare = segments.flatMap((seg) =>
  seg.flatMap((_, index) => {
    const binary = sedCall(seg, index);
    return binary && lacksSuffix(seg.slice(index + 1)) ? [binary] : [];
  }),
);
if (bare.some(isBsd)) {
  deny(
    "Blocked: on macOS (BSD sed) `sed -i` reads the next word as the backup suffix. Write `sed -i '' 's/a/b/' file` (or `sed -i.bak ...`).",
  );
}
process.exit(0);
