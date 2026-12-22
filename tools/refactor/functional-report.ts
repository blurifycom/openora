import { resolve } from 'node:path';
import { currentViolations } from '../lint/_baseline.mjs';
import { convertClasses, convertStatements } from './functional/convert.js';
import { hitsOf, rowsOf, tableOf } from './functional/tally.js';
import { openProject } from './project.js';

const PACKAGE = 'packages/core';

const target = resolve(process.argv[2] ?? PACKAGE);
const isTarget = (path: string) => path === target || path.startsWith(`${target}/`);
const hits = hitsOf(currentViolations()).filter(({ path }) => isTarget(resolve(path)));
const project = openProject(PACKAGE);
const pathsWith = (isWanted: (rule: string) => boolean) => [
  ...new Set(hits.filter(({ rule }) => isWanted(rule)).map(({ path }) => resolve(path))),
];
const outcomes = [
  ...pathsWith((rule) => rule !== 'no-class').flatMap((path) => convertStatements(project, path)),
  ...pathsWith((rule) => rule === 'no-class').flatMap((path) => convertClasses(project, path)),
].map((outcome) => ({ ...outcome, path: `${PACKAGE}/${project.rel(outcome.path)}` }));

process.stdout.write(`${tableOf(rowsOf(hits, outcomes))}\n\n`);
process.stdout.write('In brackets: what pnpm refactor:functional converts.\n');
