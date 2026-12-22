#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nestsTooDeep, placeInLayer } from './_layout.mjs';
import { type Baseline, enforceBaseline, sortBaseline } from './_numeric-baseline.js';

const rootFlag = process.argv.indexOf('--root');
const repoRoot =
  rootFlag === -1
    ? join(dirname(fileURLToPath(import.meta.url)), '../..')
    : (process.argv[rootFlag + 1] ?? '.');
const coreSrc = join(repoRoot, 'packages', 'core', 'src');
const engineDirs = new Set(['contracts', 'server', 'react', 'scripts', 'common', 'testing']);

type Check = { label: string; ok: boolean; hint: string };
type Pkg = { exports?: Record<string, unknown> };

const readPkg = (dir: string): Pkg | null => {
  const p = join(dir, 'package.json');
  if (!existsSync(p)) {
    return null;
  }
  try {
    return JSON.parse(readFileSync(p, 'utf8')) as Pkg;
  } catch {
    return null;
  }
};

const coreExports = (readPkg(join(repoRoot, 'packages', 'core'))?.exports ?? {}) as Record<
  string,
  unknown
>;

function checkDomain(dir: string, id: string): Check[] {
  const has = (rel: string) => existsSync(join(dir, rel));
  const keys = Object.keys(coreExports);
  const hasContract = keys.some(
    (k) => k === `./${id}/contract` || k.startsWith(`./${id}/contract`),
  );
  const hasRuntime = keys.some(
    (k) => k === `./${id}/plugin` || k === `./${id}/server` || k.startsWith(`./${id}/plugins/`),
  );
  return [
    {
      label: 'index.ts (slice root)',
      ok: has('index.ts'),
      hint: 'the public API source under packages/core/src/<domain>/',
    },
    {
      label: `@openora/core exports "./${id}/contract(s)"`,
      ok: hasContract,
      hint: 'cross-domain communication goes through the published contract subpath of @openora/core',
    },
    {
      label: `@openora/core exports a runtime subpath ("./${id}/plugin" | "./${id}/server" | "./${id}/plugins/*")`,
      ok: hasRuntime,
      hint: 'the plugin host loads the domain through its plugin entry - export it from @openora/core',
    },
  ];
}

const collect = (
  kind: string,
  root: string,
  check: (dir: string, name: string) => Check[],
  gate: (dir: string, name: string) => boolean,
) =>
  !existsSync(root)
    ? []
    : readdirSync(root)
        .sort()
        .map((name) => ({ kind, name, dir: join(root, name) }))
        .filter(({ dir, name }) => statSync(dir).isDirectory() && gate(dir, name))
        .map(({ kind, name, dir }) => ({ kind, name, checks: check(dir, name) }));

const results = [
  ...collect(
    'core/src',
    coreSrc,
    checkDomain,
    (dir, name) => !engineDirs.has(name) && existsSync(join(dir, 'index.ts')),
  ),
];

const placedFiles = readdirSync(coreSrc, { recursive: true, encoding: 'utf8' })
  .map((file) => `packages/core/src/${file.replaceAll('\\', '/')}`)
  .flatMap((file) => placeInLayer(file) ?? [])
  .filter(({ base }) => base.includes('.'));

const MAX_FILES_IN_FOLDER = 12;
const NOT_A_GROUP = /^(?:index|shared|agent-tools|internal-.+)$/;
const groupOfFile = (base: string) => base.replace(/(?:\.router)?\.ts$/, '');
const UNCOUNTED_LAYERS = new Set(['__tests__', 'drizzle']);

const layerPath = ({
  module,
  layer,
  groups,
}: {
  module: string;
  layer: string;
  groups: string[];
}) => ['packages/core/src', module, layer, ...groups].join('/');

function crowdedLayers(): Baseline {
  const counts = new Map<string, number>();
  for (const place of placedFiles) {
    if (
      !place.isInTestFolder &&
      place.groups.length === 0 &&
      !UNCOUNTED_LAYERS.has(place.layer) &&
      !NOT_A_GROUP.test(groupOfFile(place.base))
    ) {
      counts.set(layerPath(place), (counts.get(layerPath(place)) ?? 0) + 1);
    }
  }
  return Object.fromEntries(
    [...counts]
      .filter(([, count]) => count > MAX_FILES_IN_FOLDER)
      .map(([folder, count]) => [folder, { 'files-in-layer': count }]),
  );
}

function strayGroups(): Baseline {
  const serviceGroups = new Map<string, Set<string>>();
  for (const { module, layer, groups, isInTestFolder } of placedFiles) {
    const [group] = groups;
    if (layer === 'service' && group && group !== 'shared' && !isInTestFolder) {
      serviceGroups.set(module, (serviceGroups.get(module) ?? new Set()).add(group));
    }
  }
  return Object.fromEntries(
    placedFiles
      .filter(
        ({ layer, isInTestFolder }) => ['router', 'contract'].includes(layer) && !isInTestFolder,
      )
      .filter(({ module, groups, base }) => {
        const group = groups[0] ?? groupOfFile(base);
        const owned = serviceGroups.get(module);
        const isOwnFile = group === module.split('/').at(-1);
        return owned !== undefined && !isOwnFile && !NOT_A_GROUP.test(group) && !owned.has(group);
      })
      .map((place) => [`${layerPath(place)}/${place.base}`, { 'group-in-service': 1 }]),
  );
}

const nestedGroups = new Set(placedFiles.filter(nestsTooDeep).map(layerPath));

const failures = [
  ...results.flatMap(({ kind, name, checks }) =>
    checks
      .filter((c) => !c.ok)
      .map((c) => `  packages/${kind}/${name}: missing ${c.label}\n      -> ${c.hint}`),
  ),
  ...[...nestedGroups].map(
    (folder) =>
      `  ${folder}: a second group level\n      -> keep one level: layer/<group>/<file>, and make the inner folder its own group`,
  ),
];

if (failures.length > 0) {
  console.error(
    `[FAIL] module-shape: ${failures.length} structural problem(s):\n${failures.join('\n')}`,
  );
  process.exit(1);
}

const domains = results.filter((r) => r.kind === 'core/src').map((r) => r.name);
console.log(
  `[PASS] module-shape: ${domains.length} domains match the canonical shape ` +
    `(${domains.join(', ')}).`,
);

enforceBaseline({
  label: 'module-shape',
  root: repoRoot,
  baselineFile: 'tools/lint/shape-baseline.json',
  current: sortBaseline({ ...crowdedLayers(), ...strayGroups() }),
  flags: process.argv.slice(2),
  advice: (rule) =>
    rule === 'files-in-layer'
      ? `a layer folder holds at most ${MAX_FILES_IN_FOLDER} files; move related ones to <layer>/<group>/`
      : 'name it after a folder in service/, create that service/<group>/, or move it to shared.ts',
});
