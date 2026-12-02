#!/usr/bin/env node
// PreToolUse guard: BSD sed (macOS) takes the word after `-i` as the backup suffix, so
// `sed -i 's/a/b/' file` errors or edits the wrong file. Denied there unless the suffix is given:
// `sed -i '' ...` or `sed -i.bak ...`. GNU sed (Linux, or gnubin on a Mac) is left alone.

import { spawnSync } from 'node:child_process';
import { deny, extractCommand, readPayload, words } from './_shared.mjs';

const SEPARATORS = new Set([';', '&&', '||', '|', '&']);
// `sed` as a command word, also opening a subshell or a substitution: `(sed`, `x=$(sed`.
const SED_WORD = /^(?:\w+=)?[$({]*(?:\S*\/)?sed$/;
const KEYWORDS = new Set(['do', 'then', 'else', 'if', 'elif', 'while', 'until', '!', '(', '{']);
const WRAPPERS = new Set([
  'command',
  'env',
  'eval',
  'exec',
  'nice',
  'nohup',
  'sudo',
  'time',
  'timeout',
  'xargs',
]);
const FIND_EXEC = new Set(['-exec', '-execdir', '-ok', '-okdir']);
// Wrapper options that take the next word as their value: `sudo -u me`, `xargs -n 1`.
const VALUE_FLAGS = new Set(['-u', '-g', '-n', '-I', '-L', '-P', '-s', '-k', '-E', '-d', '-C']);
const VALUED = new Set(['-e', '-f', '--expression', '--file']);
// `-i` or `-I` alone or bundled (`-Ei`, `-ni`): the next word is then the suffix.
const IN_PLACE = /^-[A-Za-z]*[iI]$/;

const skipOptions = (seg, from) => {
  let index = from;
  while (index < seg.length) {
    if (VALUE_FLAGS.has(seg[index])) {
      index += 2;
    } else if (/^-|^\w+=|^\d+[smhd]?$/.test(seg[index])) {
      index += 1;
    } else {
      break;
    }
  }
  return index;
};

// Index of the word that runs sed in this segment, -1 when the segment runs something else.
const sedIndex = (seg) => {
  let index = 0;
  while (index < seg.length) {
    const word = seg[index];
    if (SED_WORD.test(word)) {
      return index;
    }
    if (KEYWORDS.has(word) || /^\w+=/.test(word)) {
      index += 1;
    } else if (word === 'find') {
      const exec = seg.findIndex((other, at) => at > index && FIND_EXEC.has(other));
      index = exec === -1 ? seg.length : exec + 1;
    } else if (WRAPPERS.has(word)) {
      index = skipOptions(seg, index + 1);
    } else {
      break;
    }
  }
  return -1;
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

// Only BSD sed rejects `--version`. Only the sed on PATH is run, never a path taken from the
// command; a missing, slow or unrunnable sed fails open.
const isBsd = () => {
  const { error, status } = spawnSync('sed', ['--version'], { stdio: 'ignore', timeout: 2000 });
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

const bare = segments.some((seg) => {
  const index = sedIndex(seg);
  return index !== -1 && lacksSuffix(seg.slice(index + 1));
});
if (bare && isBsd()) {
  deny(
    "Blocked: on macOS (BSD sed) `sed -i` reads the next word as the backup suffix. Write `sed -i '' 's/a/b/' file` (or `sed -i.bak ...`).",
  );
}
process.exit(0);
