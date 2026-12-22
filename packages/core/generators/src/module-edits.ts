import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const NOT_GROUPS = new Set(['shared', 'errors', '__tests__']);

export const toKebab = (v: string): string =>
  v
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/\s+/g, '-')
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '');

export const toCamel = (v: string): string =>
  toKebab(v).replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());

const toPascal = (v: string): string => toCamel(v).replace(/^./, (c) => c.toUpperCase());

function edit(file: string, pattern: RegExp, replacement: (match: string) => string): void {
  const src = readFileSync(file, 'utf8');
  if (!pattern.test(src)) {
    throw new Error(`cannot edit ${file}: expected to find ${pattern}`);
  }
  writeFileSync(file, src.replace(pattern, replacement));
}

function addImport(file: string, line: string): void {
  const src = readFileSync(file, 'utf8');
  if (!src.includes(line)) {
    edit(file, /^(?:import [\s\S]*?;\n)+/m, (imports) => `${imports}${line}\n`);
  }
}

export function findModuleDir(coreSrc: string, name: string): string {
  const parents = [coreSrc, ...readdirSync(coreSrc).map((domain) => join(coreSrc, domain))];
  const found = parents
    .map((parent) => join(parent, name))
    .filter((dir) => existsSync(join(dir, 'plugin.ts')));
  if (found.length !== 1) {
    throw new Error(
      found.length === 0
        ? `module '${name}' not found under ${coreSrc}`
        : `module '${name}' is ambiguous: ${found.join(', ')}`,
    );
  }
  return found[0] as string;
}

const entries = (dir: string) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []);

function hasGroups(moduleDir: string): boolean {
  return (
    entries(join(moduleDir, 'service')).some((e) => e.isDirectory() && !NOT_GROUPS.has(e.name)) ||
    entries(join(moduleDir, 'router')).some(
      ({ name }) =>
        name.endsWith('.router.ts') &&
        !name.startsWith('internal-') &&
        name !== `${moduleDir.split('/').at(-1)}.router.ts`,
    )
  );
}

export function addAdminResource(coreSrc: string, name: string): string {
  const targets = [
    ['contracts/schemas/iam.ts', /export const adminStatement = \{\n/, `['view'] as const`],
    ['server/auth/permissions.ts', /const adminRole = ac\.newRole\(\{\n/, `['view']`],
  ] as const;
  for (const [rel, anchor, actions] of targets) {
    const file = join(coreSrc, rel);
    if (!readFileSync(file, 'utf8').includes(`'${name}':`)) {
      edit(file, anchor, (start) => `${start}  '${name}': ${actions},\n`);
    }
  }
  return `added the '${name}' admin resource`;
}

export function addTestMigration(coreSrc: string, domain: string, name: string): string {
  const file = join(coreSrc, 'testing', 'migrate-test-db.ts');
  const alias = `migrate${toPascal(domain)}${toPascal(name)}`;
  addImport(file, `import { migrate as ${alias} } from '@openora/core/${domain}/migrate/${name}';`);
  if (!readFileSync(file, 'utf8').includes(`await ${alias}(url);`)) {
    edit(file, /\n\}\s*$/, (end) => `\n  await ${alias}(url);${end}`);
  }
  return `added ${name} migrations to the test database`;
}

function routeName(routePath: string): string {
  return toCamel(routePath.replace(/[:{]/g, 'by-').replace(/[/}]/g, '-')).replace(/^./, (c) =>
    c.toLowerCase(),
  );
}

type RouteTarget = {
  moduleDir: string;
  method: string;
  routePath: string;
  group: string;
};

function addContractEntry(target: RouteTarget, proc: string): string {
  const { moduleDir, method, routePath, group } = target;
  const moduleName = moduleDir.split('/').at(-1) as string;
  const file = [group, moduleName, 'index']
    .filter(Boolean)
    .map((base) => join(moduleDir, 'contract', `${base}.ts`))
    .find(
      (candidate) =>
        existsSync(candidate) &&
        /export const \w+Contract = \{/.test(readFileSync(candidate, 'utf8')),
    );
  if (file === undefined) {
    throw new Error(`no '<name>Contract = {' object under ${moduleDir}/contract/`);
  }
  if (!new RegExp(`\\b${proc}:`).test(readFileSync(file, 'utf8'))) {
    const entry = `  ${proc}: oc.route({ method: '${method}', path: '${routePath}' }).output(z.object({})),`;
    edit(file, /export const \w+Contract = \{/, (start) => `${start}\n${entry}`);
  }
  return file;
}

function createGroupRouter(moduleDir: string, group: string): string {
  const moduleName = moduleDir.split('/').at(-1) as string;
  const file = join(moduleDir, 'router', `${group}.router.ts`);
  if (existsSync(file)) {
    return file;
  }
  const index = join(moduleDir, 'router', 'index.ts');
  if (!readFileSync(index, 'utf8').includes('implementContract(')) {
    throw new Error(
      `${index} must build its router with implementContract before it can take groups`,
    );
  }
  const factory = `create${toPascal(moduleName)}${toPascal(group)}Routes`;
  const contract = `${toCamel(moduleName)}Contract`;
  writeFileSync(
    file,
    [
      `import type { implementContract } from '@openora/core/server';`,
      `import type { ${contract} } from '../contract/index.js';`,
      '',
      `export function ${factory}(os: ReturnType<typeof implementContract<typeof ${contract}>>) {`,
      '  return {',
      '  };',
      '}',
      '',
    ].join('\n'),
  );
  addImport(index, `import { ${factory} } from './${group}.router.js';`);
  edit(index, /os\.router\(\{/, (start) => `${start} ...${factory}(os),`);
  return file;
}

export function appendRoute(target: RouteTarget): string[] {
  const { moduleDir, routePath, group } = target;
  const moduleName = moduleDir.split('/').at(-1) as string;
  if (!group && hasGroups(moduleDir)) {
    throw new Error(`${moduleName} has service groups: pass the group this route belongs to`);
  }
  if (group && !existsSync(join(moduleDir, 'service', group))) {
    throw new Error(
      `no service/${group}/ in ${moduleName}: run 'gen use-case' for the group first`,
    );
  }
  const proc = routeName(routePath);
  const contractFile = addContractEntry(target, proc);
  const own = join(moduleDir, 'router', `${moduleName}.router.ts`);
  const routerFile = group
    ? createGroupRouter(moduleDir, group)
    : existsSync(own)
      ? own
      : join(moduleDir, 'router', 'index.ts');
  if (!readFileSync(routerFile, 'utf8').includes(`${proc}: os.${proc}`)) {
    edit(
      routerFile,
      /\n[ \t]*\}\)?;\s*\n\}\s*$/,
      (end) => `\n    ${proc}: os.${proc}.handler(() => ({})),${end}`,
    );
  }
  const touched = [contractFile, routerFile];
  return group ? [...touched, join(moduleDir, 'router', 'index.ts')] : touched;
}

export function addUseCaseError(groupDir: string, group: string, name: string): string {
  const file = join(groupDir, `${group}.errors.ts`);
  const entity = toPascal(name);
  const declaration = `export const ${entity}NotFoundError = makeNotFoundError('${entity}', 'NOT_FOUND');\n`;
  const factory = `import { makeNotFoundError } from '@openora/core/server';\n`;
  if (!existsSync(file)) {
    writeFileSync(file, `${factory}\n${declaration}`);
    return file;
  }
  if (
    !/\bmakeNotFoundError,?[\s\S]*?from '@openora\/core\/server'/.test(readFileSync(file, 'utf8'))
  ) {
    writeFileSync(file, `${factory}${readFileSync(file, 'utf8')}`);
  }
  if (!readFileSync(file, 'utf8').includes(`${entity}NotFoundError =`)) {
    writeFileSync(file, `${readFileSync(file, 'utf8')}${declaration}`);
  }
  return file;
}
