import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { type Sources, compareBodies } from './bodies.js';
import type { ClassPlan } from './class-shape.js';
import { publicExports } from './public-exports.js';
import { changedFiles, readTree, replay, snapshot } from './snapshot.js';

type Manifest = { package: string; classes?: ClassPlan[]; rewritten?: string[] };

const [manifestPath, base = 'HEAD', head] = process.argv.slice(2);
if (!manifestPath) {
  process.stderr.write('usage: pnpm check:pure-move <manifest.json> [base-ref] [head-ref]\n');
  process.exit(2);
}
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Manifest;
const plans = manifest.classes ?? [];
const rewritten = new Set(manifest.rewritten ?? []);
const planned = new Set(
  plans.flatMap((plan) => [
    plan.class,
    plan.deps,
    `create${plan.deps}`,
    ...(plan.port ? [plan.port] : []),
  ]),
);

const print = (text: string) => process.stdout.write(`${text}\n`);
const problems: string[] = [];
const byHand: string[] = [];
const file = (name: string, message: string) =>
  (rewritten.has(name) || planned.has(name) ? byHand : problems).push(message);

function checkReplay(replayed: string, headRoot: string) {
  const edited = changedFiles(
    readTree(replayed, manifest.package),
    readTree(headRoot, manifest.package),
  );
  for (const path of edited) {
    const sides = [replayed, headRoot].map((root) => join(root, path));
    const { stdout } = spawnSync(
      'git',
      [
        'diff',
        '--no-index',
        '--no-color',
        ...sides.map((side) => (existsSync(side) ? side : '/dev/null')),
      ],
      { encoding: 'utf8' },
    );
    file(path, `edited  ${path}\n${stdout}`);
  }
}

function checkBodies(before: Sources, after: Sources) {
  const paths = changedFiles(new Map(before), new Map(after));
  const only = (tree: Sources) =>
    new Map(paths.filter((path) => tree.has(path)).map((path) => [path, tree.get(path) ?? '']));
  const { total, changed } = compareBodies(only(before), only(after), plans);
  changed.forEach(({ name, kind }) => file(name, `${kind}  ${name}`));
  print(`${total - changed.length} of ${total} declarations unchanged`);
}

function checkExports(baseRoot: string, headRoot: string) {
  const before = publicExports(join(baseRoot, manifest.package));
  const after = publicExports(join(headRoot, manifest.package));
  for (const item of before.difference(after)) {
    file(item.split(' ').at(-1) ?? item, `lost export  ${item}`);
  }
  byHand.push(...[...after.difference(before)].map((item) => `new export  ${item}`));
}

const baseRoot = snapshot(base, manifest.package);
const headRoot = head ? snapshot(head, manifest.package) : resolve('.');
const replayed = replay(manifestPath, base, manifest.package);
try {
  checkReplay(replayed, headRoot);
  checkBodies(readTree(baseRoot, manifest.package), readTree(headRoot, manifest.package));
  checkExports(baseRoot, headRoot);
} finally {
  [baseRoot, replayed, ...(head ? [headRoot] : [])].forEach((root) =>
    rmSync(root, { recursive: true, force: true }),
  );
}
if (byHand.length > 0) {
  print(`\nread by hand:\n${byHand.join('\n')}`);
}
if (problems.length > 0) {
  print(`\nnot a pure move:\n${problems.join('\n')}`);
  process.exit(1);
}
