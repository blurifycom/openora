import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { ClassPlan } from './class-shape.js';
import { classToFunctions } from './class-to-functions.js';
import { type Moves, moveSymbols } from './move-symbols.js';
import { openProject } from './project.js';
import { toolBin } from './snapshot.js';
import { removeUnusedImports, tidy } from './tidy.js';

type Manifest = {
  package: string;
  module: string;
  classes?: ClassPlan[];
  moves?: Record<string, Moves>;
};

const [manifestPath] = process.argv.slice(2);
if (!manifestPath) {
  process.stderr.write('usage: pnpm refactor:split <manifest.json>\n');
  process.exit(2);
}

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Manifest;
const project = openProject(manifest.package);
const startedAt = performance.now();
const lap = (label: string) =>
  process.stdout.write(`${((performance.now() - startedAt) / 1000).toFixed(1)}s ${label}\n`);
for (const plan of manifest.classes ?? []) {
  classToFunctions(project, plan);
  lap(plan.class);
}
for (const [source, moves] of Object.entries(manifest.moves ?? {})) {
  moveSymbols(project, source, moves);
  lap(source);
}
removeUnusedImports(project, project.changed());
lap('unused imports');
tidy(project, project.changed());
lap('tidy');
const written = project.flush();
execFileSync(toolBin('oxfmt'), written, { stdio: 'inherit' });
process.stdout.write(`${written.map((path) => project.rel(path)).join('\n')}\n`);
