#!/usr/bin/env node
// PreToolUse guard: BSD sed (macOS) takes the word after `-i` as the backup suffix, so
// `sed -i 's/a/b/' file` errors or edits the wrong file. Denied there unless the suffix is given:
// `sed -i '' ...` or `sed -i.bak ...`. GNU sed (Linux, or gnubin on a Mac) is left alone.
// Fails open like every other guard: only a positive match denies.

import { spawnSync } from 'node:child_process';
import { deny, extractCommand, readPayload, words } from './_shared.mjs';

const SEPARATORS = new Set([';', '&&', '||', '|', '&']);
// Words that may sit right before `sed` in a call: wrappers, loop and branch keywords.
const LEADS = new Set([
  'command',
  'env',
  'exec',
  'nohup',
  'sudo',
  'time',
  'xargs',
  'do',
  'then',
  'else',
  '!',
  '(',
  '{',
]);
const FIND_EXEC = new Set(['-exec', '-execdir', '-ok', '-okdir']);
const VALUED = new Set(['-e', '-f', '--expression', '--file']);
// `-i` alone or bundled (`-Ei`, `-ni`): the next word is then the suffix.
const IN_PLACE = /^-[A-Za-z]*i$/;

const isSed = (seg, index) => {
  if (!/(?:^|\/)sed$/.test(seg[index])) {
    return false;
  }
  let lead = index - 1;
  while (lead >= 0 && /^-/.test(seg[lead]) && !FIND_EXEC.has(seg[lead])) {
    lead -= 1;
  }
  const word = seg[lead];
  return word === undefined || LEADS.has(word) || FIND_EXEC.has(word) || /^\w+=/.test(word);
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

// Only BSD sed rejects `--version`; a missing sed fails open.
const bsdSed = () => {
  const { error, status } = spawnSync('sed', ['--version'], { stdio: 'ignore' });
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

const bare = segments.some((seg) =>
  seg.some((_, index) => isSed(seg, index) && lacksSuffix(seg.slice(index + 1))),
);
if (bare && bsdSed()) {
  deny(
    "Blocked: on macOS (BSD sed) `sed -i` reads the next word as the backup suffix. Write `sed -i '' 's/a/b/' file` (or `sed -i.bak ...`).",
  );
}
process.exit(0);
