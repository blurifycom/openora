#!/usr/bin/env node
import { existsSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';

const repoRoot = process.cwd();

const [, , rawName] = process.argv;
if (!rawName) {
  console.error('Usage: pnpm create:service <name>');
  console.error('Example: pnpm create:service payments');
  process.exit(1);
}

const name = rawName.toLowerCase();
if (!/^[a-z][a-z0-9-]*$/.test(name)) {
  console.error(`Invalid service name "${rawName}". Use lowercase letters, digits, and dashes.`);
  process.exit(1);
}

const appDir = join(repoRoot, 'apps', name);
if (existsSync(appDir)) {
  console.error(`apps/${name} already exists.`);
  process.exit(1);
}

const configPath = join(repoRoot, 'extensions.config.ts');
const servicesList =
  /(export const services = defineServices\(extensions, \{\s*services: \[)([^\]]*)\]/;
const config = existsSync(configPath) ? readFileSync(configPath, 'utf8') : '';
const declared = servicesList.exec(config);
if (!declared) {
  console.error(
    'extensions.config.ts exports no `services = defineServices(extensions, { services: [...] })` ' +
      'to add the service to. See docs/guides/split-deployment.md.',
  );
  process.exit(1);
}
if (declared[2]?.includes(`'${name}'`)) {
  console.error(`extensions.config.ts already declares the "${name}" service.`);
  process.exit(1);
}

const pkgName = `@openora/${name}-service`;
const rootPackage: { devDependencies: Record<string, string> } = JSON.parse(
  readFileSync(join(repoRoot, 'package.json'), 'utf8'),
);

const files: Record<string, string> = {
  'package.json':
    JSON.stringify(
      {
        name: pkgName,
        version: '0.0.1',
        private: true,
        type: 'module',
        scripts: {
          build: 'tsc',
          dev: 'node --import tsx --watch src/main.ts',
          start: `node dist/apps/${name}/src/main.js`,
          'check:types': 'tsc --noEmit',
        },
        dependencies: {
          '@openora/core': 'workspace:*',
        },
        devDependencies: {
          tsx: rootPackage.devDependencies['tsx'],
          typescript: rootPackage.devDependencies['typescript'],
        },
      },
      null,
      2,
    ) + '\n',

  'tsconfig.json':
    JSON.stringify(
      {
        extends: '@openora/core/tsconfig/node-service.json',
        compilerOptions: { rootDir: '../..', outDir: 'dist' },
        include: ['src', '../../extensions.config.ts'],
      },
      null,
      2,
    ) + '\n',

  'src/main.ts': `import { createApp, loadExtensions } from '@openora/core/server';
import { user, session, account, verification, twoFactor } from '@openora/core/pam/schema/identity';
import { services } from '../../../extensions.config.js';

process.env['SERVICE_NAME'] ??= '${name}';

async function bootstrap() {
  const { listen } = await createApp({
    plugins: await loadExtensions(),
    service: services.select('${name}'),
    authSchema: { user, session, account, verification, twoFactor },
  });
  await listen();
}

bootstrap();
`,
};

writeFileSync(
  configPath,
  config.replace(
    servicesList,
    (_, head: string, list: string) => `${head}${list.trimEnd().replace(/,$/, '')}, '${name}']`,
  ),
  'utf8',
);
mkdirSync(join(appDir, 'src'), { recursive: true });
for (const [rel, content] of Object.entries(files)) {
  const dest = join(appDir, rel);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, content, 'utf8');
}

console.log(
  `Created apps/${name} (${pkgName}) booting the "${name}" service, declared in extensions.config.ts.`,
);
console.log('Next:');
console.log(
  `  1. In the placement of extensions.config.ts, move to "${name}" every module this service is`,
);
console.log('     home to. It is home to none until you do.');
console.log('  2. pnpm install');
console.log(
  `  3. DATABASE_URL=... REDIS_URL=... CORS_ORIGINS=... REALTIME_NAMESPACE=... pnpm -F ${pkgName} dev`,
);
console.warn('Before you deploy it:');
console.warn(
  '  - The modules your home modules need load here without routes, derived from dependsOn and',
);
console.warn(
  '    the binders of the ports they require and control (ADR-0069). Optional ports are not',
);
console.warn(
  '    followed: place a module whose optional binder must run beside it on the same service.',
);
console.warn(
  '  - REALTIME_NAMESPACE must match across the services that push to the same clients;',
);
console.warn(
  '    SERVICE_NAME must differ per service. A selected service refuses to boot without either.',
);
console.warn(
  '  - The boot logs every optional port left unbound and what its module skips. Read those lines.',
);
