#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BUN = join(dirname(fileURLToPath(import.meta.url)), '../../node_modules/.bin/bun');

const {
  compilerOptions: { rootDir, outDir },
  include,
  exclude = [],
} = JSON.parse(readFileSync('tsconfig.json', 'utf8'));

const toGlob = (entry) =>
  /\.tsx?$/.test(entry) ? entry : `${entry.replace(/\/\*\*\/\*$/, '')}/**/*.{ts,tsx}`;
const sources = globSync(include.map(toGlob), { exclude: [...exclude, '**/*.d.ts'] }).sort();
if (sources.length === 0) {
  console.error(`[build-package] tsconfig.json in ${process.cwd()} includes no sources`);
  process.exit(1);
}

function build(...flags) {
  const args = ['build', '--no-bundle', ...sources, '--root', rootDir, '--outdir', outDir];
  const { error, status, stdout, stderr } = spawnSync(
    BUN,
    [...args, '--target', 'node', ...flags],
    {
      encoding: 'utf8',
      maxBuffer: 1e8,
    },
  );
  if (error || status !== 0) {
    process.stderr.write(error ? `${error.message}\n` : stdout + stderr);
    process.exit(status || 1);
  }
}

const emitCheckedDeclarations = () => build('--dts');
const emitWithSourceMaps = () => build('--sourcemap=linked');

emitCheckedDeclarations();
emitWithSourceMaps();
console.log(`[build-package] ${sources.length} files -> ${outDir}`);
