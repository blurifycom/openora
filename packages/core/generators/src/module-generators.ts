import { join } from 'node:path';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { PlopTypes } from '@turbo/gen';
import {
  assertExtensionList,
  extensionsConfigFile,
  registerExtension,
} from './register-extension.js';
import {
  addAdminResource,
  addTestMigration,
  addUseCaseError,
  appendRoute,
  findModuleDir,
  toKebab,
  toCamel,
} from './module-edits.js';
import {
  type Answers,
  coreSrc,
  format,
  kebabRe,
  listDomains,
  moduleDir,
  ossOnly,
  root,
  s,
  tpl,
} from './shared.js';

function appendToBarrel(file: string, line: string, header: string): void {
  if (!existsSync(file)) {
    writeFileSync(file, `${header}\n${line}\n`);
    return;
  }
  const src = readFileSync(file, 'utf8');
  if (src.includes(line)) {
    return;
  }
  writeFileSync(file, `${src.replace(/\n*$/, '\n')}${line}\n`);
}

function wireDomainBarrels(domain: string, name: string): string {
  const dir = join(coreSrc(), domain);
  const camel = toCamel(name);
  const contractLine = `export * as ${camel} from './${name}/contract/index.js';`;
  appendToBarrel(
    join(dir, 'index.ts'),
    contractLine,
    `// Public consumer surface of the ${domain} domain - isomorphic contract barrel only.`,
  );
  appendToBarrel(
    join(dir, 'contracts.ts'),
    contractLine,
    `// Contract slices of the ${domain} domain.`,
  );
  appendToBarrel(
    join(dir, 'server.ts'),
    `export { default as ${camel}Plugin } from './${name}/plugin.js';`,
    `// Server surface of the ${domain} domain - plugin entries for the composition root.`,
  );
  return `wired '${name}' into the ${domain} domain barrels`;
}

const SUBPATH_TARGETS = [
  {
    subpath: (d: string, n: string) => `./${d}/contracts/${n}`,
    dist: (d: string, n: string) => `./dist/${d}/${n}/contract/index`,
  },
  {
    subpath: (d: string, n: string) => `./${d}/schema/${n}`,
    dist: (d: string, n: string) => `./dist/${d}/${n}/schema/index`,
  },
  {
    subpath: (d: string, n: string) => `./${d}/plugins/${n}`,
    dist: (d: string, n: string) => `./dist/${d}/${n}/plugin`,
  },
  {
    subpath: (d: string, n: string) => `./${d}/migrate/${n}`,
    dist: (d: string, n: string) => `./dist/${d}/${n}/migrate`,
  },
] as const;

const DOMAIN_TARGETS = [
  { suffix: '', file: 'index' },
  { suffix: '/contracts', file: 'contracts' },
  { suffix: '/server', file: 'server' },
] as const;

function wireCoreExports(domain: string, name: string): string {
  const pkgFile = join(root(), 'packages', 'core', 'package.json');
  const pkg = JSON.parse(readFileSync(pkgFile, 'utf8')) as {
    exports: Record<string, Record<string, string>>;
  };
  const entry = (dist: string) => ({
    types: `${dist}.d.ts`,
    import: `${dist}.js`,
    default: `${dist}.js`,
  });
  const added: string[] = [];
  const put = (subpath: string, dist: string) => {
    if (pkg.exports[subpath]) {
      return;
    }
    pkg.exports[subpath] = entry(dist);
    added.push(subpath);
  };
  for (const { suffix, file } of DOMAIN_TARGETS) {
    put(`./${domain}${suffix}`, `./dist/${domain}/${file}`);
  }
  for (const { subpath, dist } of SUBPATH_TARGETS) {
    put(subpath(domain, name), dist(domain, name));
  }
  writeFileSync(pkgFile, `${JSON.stringify(pkg, null, 2)}\n`);
  return added.length > 0
    ? `added ${added.length} subpath(s) to @openora/core exports (${added.join(', ')})`
    : 'no new @openora/core exports needed';
}

function moduleFiles(domain: string, name: string): PlopTypes.ActionType[] {
  const base = `packages/core/src/${domain}/{{kebabCase name}}`;
  const testFile = `packages/testing/src/__tests__/{{kebabCase name}}.e2e.test.ts`;
  const file = (rel: string, template: string, extra?: object): PlopTypes.ActionType => ({
    type: 'add',
    path: `${base}/${rel}`,
    templateFile: tpl(template),
    ...(extra ? { data: extra } : {}),
  });
  const barrel = (layer: string): PlopTypes.ActionType =>
    file(`${layer}/index.ts`, 'module/barrel.hbs', { file: name });
  return [
    barrel('contract'),
    file('contract/{{kebabCase name}}.ts', 'module/contract.hbs'),
    barrel('schema'),
    file('schema/{{kebabCase name}}.ts', 'module/schema.hbs'),
    file('service/{{kebabCase name}}.service.ts', 'module/service.hbs'),
    file('service/{{kebabCase name}}.errors.ts', 'module/errors.hbs'),
    file('router/index.ts', 'module/router-index.hbs'),
    file('router/{{kebabCase name}}.router.ts', 'module/router.hbs'),
    file('plugin.ts', 'module/plugin.hbs'),
    file('index.ts', 'module/index.hbs'),
    file('migrate.ts', 'module/migrate.hbs'),
    file('drizzle.config.ts', 'module/drizzle.config.hbs'),
    { type: 'add', path: testFile, templateFile: tpl('module/e2e.hbs') },
  ];
}

function moduleWiring(domain: string, name: string): PlopTypes.ActionType[] {
  return [
    () => wireDomainBarrels(domain, name),
    () => wireCoreExports(domain, name),
    () => addAdminResource(coreSrc(), name),
    () => addTestMigration(coreSrc(), domain, name),
    () => registerExtension(root(), name, `./packages/core/dist/${domain}/${name}/plugin.js`),
    () =>
      format([
        moduleDir(domain, name),
        `packages/testing/src/__tests__/${name}.e2e.test.ts`,
        join(coreSrc(), domain),
        join(coreSrc(), 'contracts', 'schemas', 'iam.ts'),
        join(coreSrc(), 'server', 'auth', 'permissions.ts'),
        join(coreSrc(), 'testing', 'migrate-test-db.ts'),
        'extensions.config.ts',
      ]),
    () => `next: pnpm gen:drizzle (this module's migration history) && pnpm regen && pnpm verify`,
  ];
}

function moduleActions(data?: Answers): PlopTypes.ActionType[] {
  ossOnly('module');
  assertExtensionList(readFileSync(extensionsConfigFile(root()), 'utf8'));
  const a = data ?? {};
  const domain = toKebab(s(a, 'domain'));
  const name = toKebab(s(a, 'name'));
  a['domain'] = domain;
  return [...moduleFiles(domain, name), ...moduleWiring(domain, name)];
}

export function moduleGenerator(plop: PlopTypes.NodePlopAPI): void {
  plop.setGenerator('module', {
    description: 'New business module under packages/core/src/<domain>/<name>',
    prompts: [
      {
        type: 'input',
        name: 'domain',
        message: `Owning domain (existing: ${listDomains().join(', ')} - or a new kebab-case name):`,
        validate: (v: string) => (kebabRe.test(v) ? true : 'use kebab-case'),
      },
      {
        type: 'input',
        name: 'name',
        message: 'Module name (kebab-case):',
        validate: (v: string) => (kebabRe.test(v) ? true : 'use kebab-case'),
      },
    ],
    actions: moduleActions,
  });
}

export function routeGenerator(plop: PlopTypes.NodePlopAPI): void {
  plop.setGenerator('route', {
    description: 'Add an oRPC procedure (contract entry + router handler) to a module',
    prompts: [
      {
        type: 'input',
        name: 'domain',
        message: `Owning domain (${listDomains().join(', ')}):`,
        validate: (v: string) => (v ? true : 'required'),
      },
      {
        type: 'input',
        name: 'module',
        message: 'Module name:',
        validate: (v: string) => (v ? true : 'required'),
      },
      {
        type: 'list',
        name: 'method',
        message: 'HTTP method:',
        choices: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
      },
      {
        type: 'input',
        name: 'path',
        message: 'Route path (eg /balance):',
        validate: (v: string) => (v ? true : 'required'),
      },
      {
        type: 'input',
        name: 'group',
        message: 'Group (folder under service/, or none for a flat module):',
        default: 'none',
        validate: (v: string) => (kebabRe.test(v) ? true : 'use kebab-case'),
      },
      {
        type: 'input',
        name: 'access',
        message: 'Access (admin or public):',
        default: 'admin',
        validate: (v: string) => (v === 'admin' || v === 'public' ? true : 'use admin or public'),
      },
    ],
    actions: (data?: Answers): PlopTypes.ActionType[] => {
      ossOnly('route');
      const a = data ?? {};
      return [
        () => {
          const name = toKebab(s(a, 'module'));
          const dir = moduleDir(toKebab(s(a, 'domain')), name);
          if (!existsSync(dir)) {
            throw new Error(`module '${name}' not found at ${dir}`);
          }
          const method = s(a, 'method').toUpperCase();
          const routePath = s(a, 'path');
          const { proc, access, touched } = appendRoute({
            coreSrc: coreSrc(),
            moduleDir: dir,
            method,
            routePath,
            group: s(a, 'group') === 'none' ? '' : toKebab(s(a, 'group')),
            isPublic: s(a, 'access') === 'public',
          });
          format(touched);
          return `added ${method} ${routePath} to ${name} as ${proc} (${access}) - implement the handler and its e2e test, then pnpm regen`;
        },
      ];
    },
  });
}

export function useCaseGenerator(plop: PlopTypes.NodePlopAPI): void {
  plop.setGenerator('use-case', {
    description: 'New use case function and its unit test in service/<group>/ of a module',
    prompts: [
      {
        type: 'input',
        name: 'module',
        message: 'Module name:',
        validate: (v: string) => (kebabRe.test(v) ? true : 'use kebab-case'),
      },
      {
        type: 'input',
        name: 'group',
        message: 'Group (folder under service/):',
        validate: (v: string) => (kebabRe.test(v) && v !== 'shared' ? true : 'use kebab-case'),
      },
      {
        type: 'input',
        name: 'name',
        message: 'Use case name (kebab-case, eg approve-withdrawal):',
        validate: (v: string) => (kebabRe.test(v) ? true : 'use kebab-case'),
      },
    ],
    actions: (data?: Answers): PlopTypes.ActionType[] => {
      ossOnly('use-case');
      const a = data ?? {};
      const dir = findModuleDir(coreSrc(), toKebab(s(a, 'module')));
      const group = toKebab(s(a, 'group'));
      const name = toKebab(s(a, 'name'));
      const groupDir = join(dir, 'service', group);
      const useCase = join(groupDir, `${name}.ts`);
      const unitTest = join(dir, '__tests__', `${name}.unit.test.ts`);
      return [
        { type: 'add', path: useCase, templateFile: tpl('use-case/use-case.hbs') },
        { type: 'add', path: unitTest, templateFile: tpl('use-case/test.hbs') },
        () => format([addUseCaseError(groupDir, group, name), useCase, unitTest]),
      ];
    },
  });
}
