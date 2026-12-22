import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, globSync, readFileSync } from 'node:fs';
import { cite, DOCS } from '../lint/_messages.mjs';

const PLUGINS = [
  'tools/lint/oxlint-boundaries-plugin.mjs',
  'tools/lint/oxlint-module-shape-plugin.mjs',
  ...globSync('tools/lint/module-shape/*.mjs'),
  'tools/lint/oxlint-functional-plugin.mjs',
  ...globSync('tools/lint/functional/*.mjs'),
  'packages/core/oxlint/no-comments-plugin.mjs',
];
const REPORT_CALLS = /\b(context\.report|reportUnlessBaselined)\(/g;

function balancedArguments(source, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < source.length; i += 1) {
    if (source[i] === '(') {
      depth += 1;
    } else if (source[i] === ')') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(openIndex + 1, i);
      }
    }
  }
  throw new Error(`unbalanced call at ${openIndex}`);
}

function reportCalls(file) {
  const source = readFileSync(file, 'utf8');
  return [...source.matchAll(REPORT_CALLS)].map((match) => ({
    file,
    line: source.slice(0, match.index).split('\n').length,
    args: balancedArguments(source, match.index + match[0].length - 1),
  }));
}

test('every lint report message cites a doc or an ADR', () => {
  const calls = PLUGINS.flatMap(reportCalls);
  assert.ok(calls.length > 20);
  const uncited = calls
    .filter(({ args }) => !/cite\(|docs\/|ADR-/.test(args))
    .map(({ file, line }) => `${file}:${line}`);
  assert.deepEqual(uncited, []);
});

test('every cited doc exists', () => {
  const missing = Object.values(DOCS).filter((path) => !existsSync(path));
  assert.deepEqual(missing, []);
});

test('cite appends the doc and refuses a path outside DOCS', () => {
  assert.equal(cite('Fix it.', DOCS.errors), 'Fix it. See docs/standards/errors.md.');
  assert.throws(() => cite('Fix it.', 'AGENTS.md'));
});

test('no lint message cites the removed AGENTS.md dependency rules heading', () => {
  for (const file of PLUGINS) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /AGENTS\.md > Dependency rules/, file);
  }
});
