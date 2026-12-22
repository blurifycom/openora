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

type Files = Map<string, string>;

const read = (files: Files, file: string): string => files.get(file) ?? readFileSync(file, 'utf8');

function edit(files: Files, file: string, pattern: RegExp, replace: (match: string) => string) {
  const src = read(files, file);
  if (!pattern.test(src)) {
    throw new Error(`cannot edit ${file}: expected to find ${pattern}`);
  }
  files.set(file, src.replace(pattern, replace));
}

function addImport(files: Files, file: string, line: string): void {
  if (!read(files, file).includes(line)) {
    edit(files, file, /^(?:import [\s\S]*?;\n)+/m, (imports) => `${imports}${line}\n`);
  }
}

function write(files: Files): string[] {
  for (const [file, src] of files) {
    writeFileSync(file, src);
  }
  return [...files.keys()];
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

const ADMIN_LISTS = [
  ['contracts/schemas/iam.ts', /export const adminStatement = \{[\s\S]*?\n\}/, ' as const'],
  ['server/auth/permissions.ts', /const adminRole = ac\.newRole\(\{[\s\S]*?\n\}/, ''],
] as const;

function addAdminAction(files: Files, coreSrc: string, resource: string, action: string): void {
  for (const [rel, block, suffix] of ADMIN_LISTS) {
    const quoted = `(?:'${resource}'|(?<![\\w'-])${resource}):\\s*\\[`;
    const entry = new RegExp(`${quoted}[^\\]]*`);
    edit(files, join(coreSrc, rel), block, (body) => {
      const found = entry.exec(body)?.[0];
      if (found === undefined) {
        return body.replace('{', `{\n  '${resource}': ['${action}']${suffix},`);
      }
      return found.includes(`'${action}'`)
        ? body
        : body.replace(found, `${found.replace(/,?\s*$/, '')}, '${action}'`);
    });
  }
}

export function addAdminResource(coreSrc: string, name: string): string {
  const files: Files = new Map();
  addAdminAction(files, coreSrc, name, 'view');
  write(files);
  return `added the '${name}' admin resource`;
}

export function addTestMigration(coreSrc: string, domain: string, name: string): string {
  const files: Files = new Map();
  const file = join(coreSrc, 'testing', 'migrate-test-db.ts');
  const alias = `migrate${toPascal(domain)}${toPascal(name)}`;
  addImport(
    files,
    file,
    `import { migrate as ${alias} } from '@openora/core/${domain}/migrate/${name}';`,
  );
  if (!read(files, file).includes(`await ${alias}(url);`)) {
    edit(files, file, /\n\}\s*$/, (end) => `\n  await ${alias}(url);${end}`);
  }
  write(files);
  return `added ${name} migrations to the test database`;
}

const ACTIONS: Record<string, string> = {
  GET: 'view',
  POST: 'create',
  PUT: 'update',
  PATCH: 'update',
  DELETE: 'delete',
};

const capitalize = (word: string): string => word.replace(/^./, (c) => c.toUpperCase());

function routeName(routePath: string): string {
  const [first = 'root', ...rest] = routePath
    .replace(/\{/g, ' by ')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  const name = `${first.toLowerCase()}${rest.map(capitalize).join('')}`;
  return /^\d/.test(name) ? `route${name}` : name;
}

export type RouteTarget = {
  coreSrc: string;
  moduleDir: string;
  method: string;
  routePath: string;
  group: string;
  isPublic: boolean;
};

function contractSources(moduleDir: string): string {
  return entries(join(moduleDir, 'contract'))
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(moduleDir, 'contract', entry.name), 'utf8'))
    .join('\n');
}

function freeName(target: RouteTarget): string {
  const { moduleDir, method, routePath } = target;
  const declared = contractSources(moduleDir);
  const literal = routePath.replace(/[{}.+*]/g, '\\$&');
  if (new RegExp(`method: '${method}',\\s*path: '${literal}'`).test(declared)) {
    throw new Error(`${method} ${routePath} already exists in the module contract`);
  }
  const base = routeName(routePath);
  const name = [base, `${base}${capitalize(method.toLowerCase())}`].find(
    (candidate) => !new RegExp(`\\b${candidate}:`).test(declared),
  );
  if (name === undefined) {
    throw new Error(`procedure name ${base} is taken in the module contract`);
  }
  return name;
}

function addContractEntry(files: Files, target: RouteTarget, proc: string): void {
  const { moduleDir, method, routePath, group } = target;
  const moduleName = moduleDir.split('/').at(-1) as string;
  const object = /export const \w+Contract = \{/;
  const file = [group, moduleName, 'index']
    .filter(Boolean)
    .map((base) => join(moduleDir, 'contract', `${base}.ts`))
    .find((candidate) => existsSync(candidate) && object.test(readFileSync(candidate, 'utf8')));
  if (file === undefined) {
    throw new Error(`no '<name>Contract = {' object under ${moduleDir}/contract/`);
  }
  const params = [...routePath.matchAll(/\{(\w+)\}/g)].map(([, name]) => `${name}: z.string()`);
  const input = params.length > 0 ? `.input(z.object({ ${params.join(', ')} }))` : '';
  const route = `oc.route({ method: '${method}', path: '${routePath}' })`;
  edit(
    files,
    file,
    object,
    (start) => `${start}\n  ${proc}: ${route}${input}.output(z.object({})),`,
  );
}

function createGroupRouter(files: Files, target: RouteTarget): string {
  const { moduleDir, group, isPublic } = target;
  const unused = isPublic ? '_' : '';
  const moduleName = moduleDir.split('/').at(-1) as string;
  const file = join(moduleDir, 'router', `${group}.router.ts`);
  if (existsSync(file)) {
    return file;
  }
  const index = join(moduleDir, 'router', 'index.ts');
  const source = read(files, index);
  const deps = /\(\s*deps: (\w+),\s*adminGuard: AdminGuard/.exec(source)?.[1];
  const depsImport = new RegExp(`import [^;]*\\b${deps}\\b[^;]*from ('[^']+');`).exec(source)?.[1];
  if (!source.includes('implementContract(') || deps === undefined || depsImport === undefined) {
    throw new Error(
      `${index} must use implementContract and take (deps, adminGuard) before it can take groups`,
    );
  }
  const factory = `${toCamel(group)}Router`;
  const contract = `${toCamel(moduleName)}Contract`;
  files.set(
    file,
    [
      `import type { AdminGuard, implementContract } from '@openora/core/server';`,
      `import type { ${contract} } from '../contract/index.js';`,
      `import type { ${deps} } from ${depsImport};`,
      '',
      `export function ${factory}(`,
      `  os: ReturnType<typeof implementContract<typeof ${contract}>>,`,
      `  ${unused}deps: ${deps},`,
      `  ${unused}adminGuard: AdminGuard,`,
      ') {',
      '  return {',
      '  };',
      '}',
      '',
    ].join('\n'),
  );
  addImport(files, index, `import { ${factory} } from './${group}.router.js';`);
  edit(files, index, /os\.router\(\{/, (start) => `${start} ...${factory}(os, deps, adminGuard),`);
  return file;
}

function adminResource(files: Files, routerFile: string, moduleDir: string): string {
  const guarded = /(?:requireAdmin\(\s*adminGuard|adminGuard\.assert\(\s*context),\s*'([\w-]+)'/g;
  const resourcesIn = (paths: string[]) => [
    ...new Set(
      paths.flatMap((path) =>
        [...read(files, path).matchAll(guarded)].map(([, name]) => `${name}`),
      ),
    ),
  ];
  const own = resourcesIn([routerFile]);
  const routers = entries(join(moduleDir, 'router')).filter((entry) => entry.isFile());
  const candidates =
    own.length > 0 ? own : resourcesIn(routers.map(({ name }) => join(moduleDir, 'router', name)));
  if (candidates.length > 1) {
    throw new Error(
      `${routerFile} could use the admin resource ${candidates.join(' or ')}: add this route by hand`,
    );
  }
  return candidates[0] ?? (moduleDir.split('/').at(-1) as string);
}

function addHandler(files: Files, file: string, target: RouteTarget, proc: string): string {
  const { moduleDir, method, isPublic } = target;
  let guard = '';
  let access = 'public';
  if (!isPublic) {
    files.set(file, read(files, file).replace(/\b_adminGuard\b/, 'adminGuard'));
    if (!/\badminGuard\b/.test(read(files, file))) {
      throw new Error(`${file} has no adminGuard in scope: pass it in, or ask for a public route`);
    }
    const resource = adminResource(files, file, moduleDir);
    const action = ACTIONS[method] as string;
    guard = `.use(requireAdmin(adminGuard, '${resource}', '${action}'))`;
    access = `${resource}:${action}`;
    addAdminAction(files, target.coreSrc, resource, action);
    if (!/import \{[^}]*\brequireAdmin\b/.test(read(files, file))) {
      addImport(files, file, `import { requireAdmin } from '@openora/core/server';`);
    }
  }
  edit(
    files,
    file,
    /\n[ \t]*\}\)?;\s*\n\}\s*$/,
    (end) => `\n    ${proc}: os.${proc}${guard}.handler(() => ({})),${end}`,
  );
  return access;
}

export function appendRoute(target: RouteTarget): {
  proc: string;
  access: string;
  touched: string[];
} {
  const { moduleDir, method, routePath, group } = target;
  const moduleName = moduleDir.split('/').at(-1) as string;
  if (!(method in ACTIONS) || !/^\/(?:[\w.~+-]+|\{\w+\}|\/)*$/.test(routePath)) {
    throw new Error(`cannot add ${method} ${routePath}: use a path such as /rooms/{id}`);
  }
  if (!group && hasGroups(moduleDir)) {
    throw new Error(`${moduleName} has service groups: pass the group this route belongs to`);
  }
  if (group && !existsSync(join(moduleDir, 'service', group))) {
    throw new Error(
      `no service/${group}/ in ${moduleName}: run 'gen use-case' for the group first`,
    );
  }
  const files: Files = new Map();
  const proc = freeName(target);
  addContractEntry(files, target, proc);
  const own = join(moduleDir, 'router', `${moduleName}.router.ts`);
  const routerFile = group
    ? createGroupRouter(files, target)
    : existsSync(own)
      ? own
      : join(moduleDir, 'router', 'index.ts');
  const access = addHandler(files, routerFile, target, proc);
  return { proc, access, touched: write(files) };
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
