import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { exportedDeclaration, exportedNames, readRouter } from '../composition.js';
import { repoRoot, read, walk } from './repo.js';

type ModuleSrc = { id: string; domain: string; srcDir: string };

export function moduleSrcDirs(): ModuleSrc[] {
  const out: ModuleSrc[] = [];
  const hasPlugin = (srcDir: string): boolean => existsSync(join(srcDir, 'plugin.ts'));
  const isDir = (p: string): boolean => {
    try {
      return statSync(p).isDirectory();
    } catch {
      return false;
    }
  };
  const coreSrc = join(repoRoot, 'packages', 'core', 'src');
  const engineDirs = new Set(['contracts', 'server', 'react']);
  if (existsSync(coreSrc)) {
    for (const d of readdirSync(coreSrc)) {
      const dsrc = join(coreSrc, d);
      if (!isDir(dsrc) || engineDirs.has(d)) {
        continue;
      }
      if (hasPlugin(dsrc)) {
        out.push({ id: d, domain: d, srcDir: dsrc });
      } else {
        for (const member of readdirSync(dsrc)) {
          const msrc = join(dsrc, member);
          if (isDir(msrc) && hasPlugin(msrc)) {
            out.push({ id: member, domain: d, srcDir: msrc });
          }
        }
      }
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

type ModuleInfo = { id: string; group: string; tables: string[]; routes: string[] };

const isRouterFactory = (name: string): boolean => /^create\w*Router$/.test(name);

function extractRoutes(moduleId: string, routerDir: string): string[] {
  const index = join(routerDir, 'index.ts');
  if (!existsSync(index)) {
    return [];
  }
  const trees = exportedNames(index)
    .filter(isRouterFactory)
    .flatMap((name) => exportedDeclaration(index, name) ?? [])
    .map((router) => readRouter(router, moduleId));
  if (trees.length === 0) {
    throw new Error(`[catalog] ${index} exports no create<Name>Router factory to read routes from`);
  }
  const read = new Set(trees.flatMap(({ files }) => [...files]));
  const orphan = walk(routerDir, '.router.ts').find(
    (file) => !basename(file).startsWith('internal-') && !read.has(file),
  );
  if (orphan) {
    throw new Error(
      `[catalog] ${orphan} is not composed by router/index.ts, so its routes are missing`,
    );
  }
  return trees.flatMap(({ routes }) => routes).sort();
}

export function collectModules(): ModuleInfo[] {
  return moduleSrcDirs().map(({ id, domain, srcDir }) => ({
    id,
    group: domain,
    tables: walk(join(srcDir, 'schema'), '.ts')
      .flatMap((file) => [...read(file).matchAll(/pgTable\(\s*'([^']+)'/g)])
      .map((match) => match[1] ?? '')
      .sort(),
    routes: extractRoutes(id, join(srcDir, 'router')),
  }));
}
