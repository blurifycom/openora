import { execFileSync } from 'node:child_process';
import {
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CORE = join(ROOT, 'packages/core');

export const ABSOLUTE_FLOOR_BYTES = 2048;
export const RELATIVE_FLOOR = 0.03;
export const WHOLE_SUBPATH_RATIO = 0.95;

export const BROWSER_SUBPATHS = [
  { subpath: './react', symbol: 'createClient' },
  { subpath: './engagement/react', symbol: 'useNotifications' },
  { subpath: './pam/react', symbol: 'useCurrentUser' },
  { subpath: './fx/react', symbol: 'useExchangeRate' },
  { subpath: './contracts/kit', symbol: 'PageQuerySchema' },
];

function loadEsbuild() {
  const fromTsx = createRequire(createRequire(join(ROOT, 'package.json')).resolve('tsx'));
  return fromTsx('esbuild');
}

function packStats() {
  const output = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: CORE,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const [pack] = JSON.parse(output);
  const sum = (match) =>
    pack.files.filter((file) => match(file.path)).reduce((total, file) => total + file.size, 0);
  const isTypes = (path) => /\.d\.[cm]?ts(\.map)?$/.test(path);
  const isJs = (path) => /\.[cm]?js(\.map)?$/.test(path);
  return {
    packedBytes: pack.size,
    unpackedBytes: pack.unpackedSize,
    files: pack.entryCount,
    jsBytes: sum(isJs),
    typesBytes: sum(isTypes),
  };
}

function entryFile(pkg, subpath) {
  const target = pkg.exports[subpath];
  const file = typeof target === 'string' ? target : (target.import ?? target.default);
  return join(CORE, file);
}

async function bundleGzip(esbuild, contents, external) {
  const result = await esbuild.build({
    stdin: { contents, resolveDir: CORE, loader: 'js' },
    bundle: true,
    minify: true,
    format: 'esm',
    platform: 'browser',
    write: false,
    logLevel: 'silent',
    external,
  });
  const code = result.outputFiles[0].contents;
  return { minBytes: code.byteLength, gzipBytes: gzipSync(code, { level: 9 }).byteLength };
}

async function subpathStats(esbuild, pkg) {
  const external = Object.keys(pkg.peerDependencies ?? {}).flatMap((name) => [name, `${name}/*`]);
  const out = {};
  for (const { subpath, symbol } of BROWSER_SUBPATHS) {
    const file = JSON.stringify(entryFile(pkg, subpath));
    try {
      const one = await bundleGzip(
        esbuild,
        `import { ${symbol} } from ${file};\nglobalThis.probe = ${symbol};\n`,
        external,
      );
      const whole = await bundleGzip(
        esbuild,
        `import * as all from ${file};\nglobalThis.probe = all;\n`,
        external,
      );
      out[subpath] = {
        symbol,
        ...one,
        wholeGzipBytes: whole.gzipBytes,
        treeShakeRatio: Number((one.gzipBytes / Math.max(whole.gzipBytes, 1)).toFixed(3)),
      };
    } catch (error) {
      out[subpath] = { symbol, error: String(error.message ?? error).split('\n')[0] };
    }
  }
  return out;
}

function dirBytes(dir) {
  return readdirSync(dir, { withFileTypes: true }).reduce((total, entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === 'node_modules' ? total : total + dirBytes(path);
    }
    return entry.isFile() ? total + statSync(path).size : total;
  }, 0);
}

function dependencyStats(pkg) {
  const out = {};
  for (const [name, version] of Object.entries(pkg.dependencies ?? {})) {
    const dir = join(CORE, 'node_modules', name);
    out[name] = {
      version,
      installedBytes: existsSync(dir) ? dirBytes(realpathSync(dir)) : null,
    };
  }
  return out;
}

export async function measure() {
  const pkg = JSON.parse(readFileSync(join(CORE, 'package.json'), 'utf8'));
  if (!existsSync(join(CORE, 'dist'))) {
    throw new Error('packages/core/dist is missing: run pnpm --filter @openora/core build first.');
  }
  const esbuild = loadEsbuild();
  return {
    bundler: `esbuild ${esbuild.version}`,
    sideEffects: pkg.sideEffects ?? null,
    pack: packStats(),
    subpaths: await subpathStats(esbuild, pkg),
    dependencies: dependencyStats(pkg),
  };
}

export function exceedsFloors(current, baseline) {
  const delta = current - baseline;
  return (
    Math.abs(delta) > ABSOLUTE_FLOOR_BYTES && Math.abs(delta) > Math.abs(baseline) * RELATIVE_FLOOR
  );
}

function metric(name, current, baseline) {
  if (baseline === undefined || baseline === null) {
    return { name, current, baseline: null, delta: null, flagged: false };
  }
  return {
    name,
    current,
    baseline,
    delta: current - baseline,
    flagged: exceedsFloors(current, baseline),
  };
}

export function compare(current, baseline) {
  if (!baseline) {
    return { status: 'no baseline', metrics: [], newDependencies: [] };
  }
  const metrics = [
    metric('tarball (packed)', current.pack.packedBytes, baseline.pack?.packedBytes),
    ...Object.entries(current.subpaths)
      .filter(([, stat]) => stat.gzipBytes !== undefined)
      .map(([subpath, stat]) =>
        metric(`${subpath} (gzip)`, stat.gzipBytes, baseline.subpaths?.[subpath]?.gzipBytes),
      ),
  ];
  const baseDeps = baseline.dependencies ?? {};
  const newDependencies = Object.entries(current.dependencies)
    .filter(([name]) => !(name in baseDeps))
    .map(([name, dep]) => ({ name, ...dep }));
  const flagged = metrics.some((entry) => entry.flagged) || newDependencies.length > 0;
  return { status: flagged ? 'flagged' : 'ok', metrics, newDependencies };
}

export function compareWithBaseline(current, path) {
  if (!path || !existsSync(path)) {
    return compare(current, null);
  }
  let baseline;
  try {
    baseline = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    baseline = null;
  }
  if (!baseline || typeof baseline !== 'object' || Array.isArray(baseline)) {
    return { status: 'not measured', metrics: [], newDependencies: [] };
  }
  return compare(current, baseline);
}

const kb = (bytes) =>
  bytes === null || bytes === undefined ? '-' : `${(bytes / 1024).toFixed(1)} KB`;
const signedKb = (bytes) => (bytes === null ? '-' : `${bytes > 0 ? '+' : ''}${kb(bytes)}`);
const percent = (delta, base) =>
  delta === null || !base ? '' : ` (${delta > 0 ? '+' : ''}${((delta / base) * 100).toFixed(1)}%)`;

export function renderMarkdown(current, comparison) {
  const { pack } = current;
  const lines = [
    `### Package size (${current.bundler}, report only)`,
    '',
    `Tarball: ${kb(pack.packedBytes)} packed, ${kb(pack.unpackedBytes)} unpacked, ${pack.files} files (JS ${kb(pack.jsBytes)}, .d.ts ${kb(pack.typesBytes)}). sideEffects: ${current.sideEffects === null ? 'not set' : JSON.stringify(current.sideEffects)}.`,
    '',
    '| subpath | symbol | min | gzip | whole subpath gzip | one / whole |',
    '|---|---|--:|--:|--:|--:|',
    ...Object.entries(current.subpaths).map(([subpath, stat]) =>
      stat.error
        ? `| \`${subpath}\` | \`${stat.symbol}\` | error: ${stat.error} | | | |`
        : `| \`${subpath}\` | \`${stat.symbol}\` | ${kb(stat.minBytes)} | ${kb(stat.gzipBytes)} | ${kb(stat.wholeGzipBytes)} | ${stat.treeShakeRatio}${stat.treeShakeRatio >= WHOLE_SUBPATH_RATIO ? ' ⚠' : ''} |`,
    ),
    '',
    `⚠ one / whole at ${WHOLE_SUBPATH_RATIO} or above: importing one symbol pulls about the whole subpath.`,
    '',
  ];
  if (comparison.status === 'no baseline') {
    return [...lines, 'Compared with dev: no baseline.', ''].join('\n');
  }
  if (comparison.status === 'not measured') {
    return [...lines, 'Compared with dev: not measured, the baseline file is unreadable.', ''].join(
      '\n',
    );
  }
  lines.push(
    `Compared with dev: ${comparison.status === 'flagged' ? 'flagged' : 'within floors'} (floors: ${ABSOLUTE_FLOOR_BYTES / 1024} KB and ${RELATIVE_FLOOR * 100}%, both must be exceeded).`,
    '',
    '| metric | dev | this PR | delta |',
    '|---|--:|--:|--:|',
    ...comparison.metrics.map(
      (entry) =>
        `| ${entry.name} | ${kb(entry.baseline)} | ${kb(entry.current)} | ${entry.baseline === null ? 'new' : `${signedKb(entry.delta)}${percent(entry.delta, entry.baseline)}`}${entry.flagged ? ' ⚠' : ''} |`,
    ),
    '',
  );
  if (comparison.newDependencies.length > 0) {
    lines.push(
      'New runtime dependencies:',
      '',
      ...comparison.newDependencies.map(
        (dep) => `- \`${dep.name}@${dep.version}\`, installed ${kb(dep.installedBytes)}`,
      ),
      '',
    );
  }
  return lines.join('\n');
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { out: { type: 'string' }, baseline: { type: 'string' } },
  });
  const current = await measure();
  if (values.out) {
    writeFileSync(values.out, `${JSON.stringify(current, null, 2)}\n`);
  }
  process.stdout.write(renderMarkdown(current, compareWithBaseline(current, values.baseline)));
}
