import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compare, renderMarkdown } from '../pr/size-report.mjs';

const report = ({ gzip = 100_000, packed = 1_000_000, dependencies = { zod: '4.6.7' } } = {}) => ({
  bundler: 'esbuild 0.28.2',
  sideEffects: null,
  pack: { packedBytes: packed, unpackedBytes: packed * 8, files: 10, jsBytes: 1, typesBytes: 1 },
  subpaths: {
    './react': {
      symbol: 'createClient',
      minBytes: gzip * 4,
      gzipBytes: gzip,
      wholeGzipBytes: gzip,
      treeShakeRatio: 1,
    },
  },
  dependencies: Object.fromEntries(
    Object.entries(dependencies).map(([name, version]) => [name, { version, installedBytes: 10 }]),
  ),
});

const reactMetric = (comparison) =>
  comparison.metrics.find((entry) => entry.name === './react (gzip)');

test('a delta under both floors is not flagged', () => {
  const comparison = compare(report({ gzip: 101_000 }), report());
  assert.equal(comparison.status, 'ok');
  assert.equal(reactMetric(comparison).flagged, false);
});

test('a delta over the absolute floor only is not flagged', () => {
  const comparison = compare(report({ gzip: 102_500 }), report());
  assert.equal(reactMetric(comparison).delta, 2_500);
  assert.equal(reactMetric(comparison).flagged, false);
  assert.equal(comparison.status, 'ok');
});

test('a delta over the relative floor only is not flagged', () => {
  const comparison = compare(report({ gzip: 1_500 }), report({ gzip: 1_000 }));
  assert.equal(reactMetric(comparison).flagged, false);
  assert.equal(comparison.status, 'ok');
});

test('a delta over both floors is flagged, growth or shrink', () => {
  const grew = compare(report({ gzip: 104_000 }), report());
  assert.equal(reactMetric(grew).flagged, true);
  assert.equal(grew.status, 'flagged');
  assert.match(renderMarkdown(report({ gzip: 104_000 }), grew), /\+3\.9 KB \(\+4\.0%\) ⚠/);
  const shrank = compare(report({ gzip: 96_000 }), report());
  assert.equal(reactMetric(shrank).flagged, true);
});

test('the packed tarball uses the same floors', () => {
  const comparison = compare(report({ packed: 1_040_000 }), report());
  assert.equal(comparison.metrics.find((entry) => entry.name === 'tarball (packed)').flagged, true);
  assert.equal(comparison.status, 'flagged');
});

test('any new runtime dependency is flagged with no size change', () => {
  const current = report({ dependencies: { zod: '4.6.7', 'left-pad': '1.3.0' } });
  const comparison = compare(current, report());
  assert.equal(comparison.status, 'flagged');
  assert.deepEqual(
    comparison.newDependencies.map((dep) => dep.name),
    ['left-pad'],
  );
  assert.match(renderMarkdown(current, comparison), /`left-pad@1\.3\.0`/);
});

test('a version bump of an existing dependency is not a new dependency', () => {
  const comparison = compare(report({ dependencies: { zod: '4.7.0' } }), report());
  assert.deepEqual(comparison.newDependencies, []);
});

test('a subpath missing from the baseline is reported as new, not flagged', () => {
  const baseline = { ...report(), subpaths: {} };
  const comparison = compare(report(), baseline);
  assert.equal(reactMetric(comparison).baseline, null);
  assert.equal(reactMetric(comparison).flagged, false);
});

test('a missing baseline reads "no baseline", never a pass', () => {
  for (const baseline of [null, undefined]) {
    const comparison = compare(report(), baseline);
    assert.equal(comparison.status, 'no baseline');
    assert.notEqual(comparison.status, 'ok');
    const markdown = renderMarkdown(report(), comparison);
    assert.match(markdown, /no baseline/);
    assert.doesNotMatch(markdown, /within floors/);
  }
});
