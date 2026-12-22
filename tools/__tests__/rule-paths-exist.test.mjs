import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, resolve } from 'node:path';
import { globToRegExp } from '../pr/classify.mjs';
import { RULES } from '../pr/risk-rules.mjs';

const root = resolve(import.meta.dirname, '../..');
const tracked = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' })
  .split('\n')
  .filter(Boolean);
const cruiser = createRequire(import.meta.url)('../../.dependency-cruiser.cjs');

const watchedBeforeTheyExist = ['packages/core/src/**/*{age-verification,gdpr,data-rights}*'];
const buildOutput = 'dist';

const folderGroup = /\((?:\?:)?([\w/-]+(?:\|[\w/-]+)+)\)(?=\/)/;

function expandFolders(pattern) {
  const group = folderGroup.exec(pattern);
  return group
    ? group[1]
        .split('|')
        .filter((folder) => folder !== buildOutput)
        .flatMap((folder) =>
          expandFolders(
            pattern.slice(0, group.index) + folder + pattern.slice(group.index + group[0].length),
          ),
        )
    : [pattern];
}

const deadPatterns = (patterns, flags) =>
  patterns
    .flatMap(expandFolders)
    .filter((pattern) => !tracked.some((file) => new RegExp(pattern, flags).test(file)));

const deadGlobs = (globs) =>
  globs.filter((glob) => !tracked.some((file) => globToRegExp(glob).test(file)));

function deadLiterals(source) {
  const paths = [...source.matchAll(/packages\/[\w-]+\/src(?:\/[\w.-]+)+/g)].map(([path]) => path);
  const names = [...source.matchAll(/'(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)*\.ts'/g)].map(([name]) =>
    name.slice(1, -1),
  );
  return [
    ...paths.filter(
      (path) => !tracked.some((file) => file === path || file.startsWith(`${path}/`)),
    ),
    ...names.filter((name) => !tracked.some((file) => file.endsWith(`/${name}`))),
  ];
}

test('a path that matches no file is reported', () => {
  assert.deepEqual(deadPatterns(['^packages/(?:core|gone)/src/']), ['^packages/gone/src/']);
  assert.deepEqual(deadGlobs(['packages/core/**', 'packages/gone/**']), ['packages/gone/**']);
  assert.deepEqual(deadLiterals("'gone-file.ts' 'plugin.ts' packages/core/src/gone/index.ts"), [
    'packages/core/src/gone/index.ts',
    'gone-file.ts',
  ]);
});

test('every path in .dependency-cruiser.cjs matches a file', () => {
  const patterns = cruiser.forbidden
    .flatMap(({ from, to }) => [from.path, from.pathNot, to.path, to.pathNot])
    .flat()
    .filter((pattern) => pattern && !pattern.includes('$1'));
  assert.deepEqual(deadPatterns(patterns), []);
});

test('every path in risk-rules.mjs matches a file', () => {
  const rules = [...RULES.risk, ...RULES.low, ...RULES.sections];
  const globs = rules.flatMap(({ include = [] }) => include);
  assert.deepEqual(
    deadGlobs([RULES.core, ...globs, ...RULES.semver.minorPaths]),
    watchedBeforeTheyExist,
  );
  assert.deepEqual(
    deadPatterns(
      rules.flatMap(({ paths = [] }) => paths),
      'i',
    ),
    [],
  );
});

const pluginSources = tracked.filter((file) =>
  /^tools\/lint\/(?:oxlint-[\w-]+-plugin|(?:module-shape|functional)\/[\w-]+)\.mjs$/.test(file),
);

for (const plugin of pluginSources) {
  test(`every path in ${basename(plugin)} matches a file`, () => {
    assert.deepEqual(deadLiterals(readFileSync(resolve(root, plugin), 'utf8')), []);
  });
}
