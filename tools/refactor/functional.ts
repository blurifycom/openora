import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { isInScope } from '../lint/functional/_functional-scope.mjs';
import { type Outcome, convertClasses, convertStatements } from './functional/convert.js';
import { openProject } from './project.js';
import { toolBin } from './snapshot.js';

const USAGE = `usage: pnpm refactor:functional <file|dir...> [--dry-run]
       pnpm refactor:functional <file> --rename <method|Class>=<function> [--dry-run]
`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    'dry-run': { type: 'boolean', default: false },
    rename: { type: 'string', multiple: true, default: [] },
  },
});
const targets = positionals.map((path) => resolve(path));
const pairs = values.rename.map((pair) => pair.split('=') as [string, string]);
const isMalformed = pairs.some((pair) => pair.length !== 2 || pair.includes(''));
const isBroadRename = pairs.length > 0 && (targets.length > 1 || isDirectory(targets[0]));
if (targets.length === 0 || isMalformed || isBroadRename) {
  process.stderr.write(USAGE);
  process.exit(2);
}

function isDirectory(path: string | undefined) {
  return path !== undefined && statSync(path).isDirectory();
}

const project = openProject('packages/core');
const paths = project
  .sources()
  .map((file) => file.fileName)
  .filter(isInScope)
  .filter((path) => targets.some((target) => path === target || path.startsWith(`${target}/`)));
if (paths.length === 0) {
  process.stderr.write('no source file of packages/core in scope of the functional rules there\n');
  process.exit(2);
}

const renames = Object.fromEntries(pairs);
const outcomes = paths.flatMap((path) => [
  ...convertStatements(project, path),
  ...convertClasses(project, path, renames),
]);
const line = ({ name, path, refusal, rule }: Outcome) =>
  `${refusal ? 'refused  ' : 'converted'} ${rule} ${project.rel(path)} ${name}${refusal ? `: ${refusal}` : ''}\n`;
process.stdout.write(outcomes.map(line).join(''));

const converted = outcomes.filter((outcome) => !outcome.refusal);
if (converted.length > 0 && !values['dry-run']) {
  const written = project.flush();
  execFileSync(toolBin('oxfmt'), written, { stdio: 'inherit' });
}
process.stdout.write(
  `${values['dry-run'] ? 'would convert' : 'converted'} ${converted.length}, refused ${outcomes.length - converted.length}\n`,
);
