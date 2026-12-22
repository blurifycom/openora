import { resolve, dirname, isAbsolute } from 'node:path';
import { existsSync } from 'node:fs';
import type { PluginEntry } from './load-plugins.js';

export async function loadExtensions(
  filter?: (entries: PluginEntry[]) => PluginEntry[],
): Promise<PluginEntry[]> {
  const fromEnv = process.env['EXTENSIONS_CONFIG'];
  const configPath = fromEnv
    ? isAbsolute(fromEnv)
      ? fromEnv
      : resolve(process.cwd(), fromEnv)
    : findConfigUpwards(process.cwd());

  const mod = (await import(configPath)) as { extensions: PluginEntry[] };
  const configDir = dirname(configPath);

  const resolved = mod.extensions.map((entry) => ({
    ...entry,
    path: isAbsolute(entry.path) ? entry.path : resolve(configDir, entry.path),
  }));

  return filter ? filter(resolved) : resolved;
}

const MAX_LOOKUP_DEPTH = 8;

function withAncestors(dir: string, depth: number): string[] {
  const parent = dirname(dir);
  return depth === 1 || parent === dir ? [dir] : [dir, ...withAncestors(parent, depth - 1)];
}

function findConfigUpwards(start: string): string {
  const found = withAncestors(start, MAX_LOOKUP_DEPTH)
    .flatMap((dir) => ['.js', '.ts'].map((ext) => resolve(dir, `extensions.config${ext}`)))
    .find((candidate) => existsSync(candidate));
  if (found === undefined) {
    throw new Error(
      `extensions.config.js not found above ${start}. ` +
        `Set EXTENSIONS_CONFIG to point at it explicitly.`,
    );
  }
  return found;
}
