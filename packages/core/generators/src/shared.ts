import { dirname, join } from 'node:path';
import { existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const pkgDir = dirname(require.resolve('@openora/core/package.json'));
export const tpl = (name: string): string => join(pkgDir, 'generators', 'src', 'templates', name);

export const kebabRe = /^[a-z][a-z0-9-]*$/;

export type Answers = Record<string, unknown>;
export const s = (a: Answers, k: string): string => String(a[k] ?? '');

export const root = (): string => process.cwd();
export const coreSrc = (): string => join(root(), 'packages', 'core', 'src');
const isOssRepo = (): boolean => existsSync(join(coreSrc(), 'contracts'));

export const ossOnly = (gen: string): void => {
  if (!isOssRepo()) {
    throw new Error(
      `'gen ${gen}' is an OSS-core generator and only runs inside the oss monorepo. ` +
        `In a consumer repo, extend via 'gen plugin' / 'gen adapter' overlays instead.`,
    );
  }
};

export function format(paths: string[]): string {
  execFileSync(join(root(), 'node_modules', '.bin', 'oxfmt'), paths, {
    cwd: root(),
    stdio: 'inherit',
  });
  return `formatted ${paths.length} path(s)`;
}

const ENGINE_ZONES = new Set(['contracts', 'server', 'react', 'common', 'testing', 'scripts']);

export function listDomains(): string[] {
  const src = coreSrc();
  if (!existsSync(src)) {
    return [];
  }
  return readdirSync(src)
    .filter((name) => !ENGINE_ZONES.has(name))
    .filter((name) => existsSync(join(src, name, 'index.ts')))
    .sort();
}

export function moduleDir(domain: string, name: string): string {
  return join(coreSrc(), domain, name);
}
