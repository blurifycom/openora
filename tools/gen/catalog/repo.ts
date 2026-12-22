import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = process.argv[2]
  ? resolve(process.argv[2])
  : join(dirname(fileURLToPath(import.meta.url)), '../../..');

export const read = (p: string): string => (existsSync(p) ? readFileSync(p, 'utf8') : '');

export function walk(dir: string, ext: string, acc: string[] = []): string[] {
  if (!existsSync(dir)) {
    return acc;
  }
  for (const e of readdirSync(dir)) {
    if (e.startsWith('node_modules') || ['dist', '.next', '.turbo', 'coverage'].includes(e)) {
      continue;
    }
    const full = join(dir, e);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      walk(full, ext, acc);
    } else if (full.endsWith(ext)) {
      acc.push(full);
    }
  }
  return acc;
}
