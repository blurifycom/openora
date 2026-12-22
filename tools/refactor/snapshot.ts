import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const TOOL_ROOT = resolve(import.meta.dirname, '../..');

export const toolBin = (name: string) => join(TOOL_ROOT, 'node_modules/.bin', name);

export function snapshot(ref: string, packageDir: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pure-move-')));
  const archive = execFileSync('git', ['archive', ref], { maxBuffer: 1 << 30 });
  execFileSync('tar', ['-x', '-C', root], { input: archive });
  for (const modules of ['node_modules', join(packageDir, 'node_modules')]) {
    if (existsSync(modules)) {
      symlinkSync(resolve(modules), join(root, modules));
    }
  }
  return root;
}

export function replay(manifestPath: string, ref: string, packageDir: string) {
  const root = snapshot(ref, packageDir);
  const split = join(import.meta.dirname, 'split.ts');
  execFileSync(toolBin('tsx'), [split, resolve(manifestPath)], { cwd: root, stdio: 'pipe' });
  return root;
}

export function readTree(root: string, dir: string) {
  const files = readdirSync(join(root, dir), { recursive: true, withFileTypes: true });
  return new Map(
    files
      .filter((item) => item.isFile())
      .map((item) => join(item.parentPath, item.name))
      .map((path) => [path.slice(root.length + 1), readFileSync(path, 'utf8')] as const),
  );
}

export function changedFiles(left: Map<string, string>, right: Map<string, string>) {
  return [...new Set([...left.keys(), ...right.keys()])]
    .filter((path) => left.get(path) !== right.get(path))
    .sort();
}
