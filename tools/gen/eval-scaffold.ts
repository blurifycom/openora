#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const keep = process.argv.includes('--keep');
const DOMAIN = 'pam';
const MODULE = 'eval-fixture';
const GROUP = 'review';
const USE_CASE = 'approve-eval';
const moduleRel = `packages/core/src/${DOMAIN}/${MODULE}`;
const e2eRel = `packages/testing/src/__tests__/${MODULE}.e2e.test.ts`;
const started = Date.now();
const copy = realpathSync(mkdtempSync(join(tmpdir(), 'scaffold-eval-')));

const env = {
  ...process.env,
  PATH: `${join(copy, 'node_modules', '.bin')}:${process.env['PATH']}`,
  TURBO_TELEMETRY_DISABLED: '1',
  DO_NOT_TRACK: '1',
};

function run(label: string, bin: string, args: string[], cwd = '.'): void {
  console.log(`\n> ${label}`);
  const result = spawnSync(bin, args, { stdio: 'inherit', cwd: join(copy, cwd), env });
  if (result.status !== 0) {
    throw new Error(`${label} exited ${result.status ?? result.signal}`);
  }
}

const rootBin = (name: string) => join(copy, 'node_modules', '.bin', name);
const coreBin = (name: string) => join(copy, 'packages/core/node_modules/.bin', name);
const tsx = (label: string, args: string[]) => run(label, rootBin('tsx'), args);
const gen = (...args: string[]) => tsx(`gen ${args.join(' ')}`, ['tools/gen/gen.ts', ...args]);

function copyWorkspace(): void {
  const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], {
    cwd: root,
    maxBuffer: 64 * 1024 * 1024,
  })
    .toString()
    .split('\0')
    .filter((file) => file !== '' && existsSync(join(root, file)));
  for (const file of files) {
    mkdirSync(dirname(join(copy, file)), { recursive: true });
    copyFileSync(join(root, file), join(copy, file));
  }

  mkdirSync(join(copy, 'node_modules'));
  for (const entry of readdirSync(join(root, 'node_modules'))) {
    const source = join(root, 'node_modules', entry);
    const target = join(copy, 'node_modules', entry);
    if (entry === '@openora' || entry === '.bin') {
      cpSync(source, target, { recursive: true, verbatimSymlinks: true });
    } else {
      symlinkSync(source, target);
    }
  }
  const packageDirs = new Set(
    files.filter((file) => file.endsWith('/package.json')).map((file) => dirname(file)),
  );
  for (const dir of packageDirs) {
    const source = join(root, dir, 'node_modules');
    if (existsSync(source)) {
      cpSync(source, join(copy, dir, 'node_modules'), {
        recursive: true,
        verbatimSymlinks: true,
      });
    }
  }
  execFileSync('git', ['init', '--quiet'], { cwd: copy });
}

function assertGuardReusesResource(module: string, resource: string): void {
  const permissions = readFileSync(
    join(copy, 'packages/core/src/server/auth/permissions.ts'),
    'utf8',
  );
  const name = module.split('/').at(-1);
  if (new RegExp(`['\\s]${name}'?:\\s*\\[`).test(permissions)) {
    throw new Error(`gen route added a '${name}' admin resource; ${module} uses '${resource}'`);
  }
}

function assertRoutesInCatalog(): void {
  const catalog = readFileSync(join(copy, 'docs', 'catalog.json'), 'utf8');
  const missing = [
    'list',
    'get',
    'evalFixtureApprovals',
    'evalFixtureApprovalsDelete',
    'evalFixtureByIdNotes',
    'evalFixturePublic',
  ]
    .map((route) => `${MODULE}.${route}`)
    .filter((route) => !catalog.includes(`"${route}"`));
  if (missing.length > 0) {
    throw new Error(`routes missing from the generated catalog: ${missing.join(', ')}`);
  }
}

try {
  copyWorkspace();

  gen('module', DOMAIN, MODULE);
  gen('use-case', MODULE, GROUP, USE_CASE);
  const route = (method: string, path: string, ...rest: string[]) =>
    gen('route', DOMAIN, MODULE, method, path, ...rest);
  route('POST', `/${MODULE}/approvals`, GROUP);
  route('DELETE', `/${MODULE}/approvals`, GROUP);
  route('POST', `/${MODULE}/{id}/notes`, GROUP);
  route('GET', `/${MODULE}-public`, GROUP, 'public');
  gen('route', 'engagement', 'chat-commands', 'POST', '/chat-commands/eval-fixture');
  assertGuardReusesResource('engagement/chat-commands', 'chat-command');
  tsx('sync tsconfig paths', ['tools/gen/sync-tsconfig-paths.ts']);

  run('lint', rootBin('oxlint'), ['--deny-warnings', moduleRel, e2eRel]);
  run('format', rootBin('oxfmt'), ['--check', moduleRel, e2eRel]);
  run('drizzle-kit generate', coreBin('drizzle-kit'), ['generate'], moduleRel);
  tsx('module shape', ['tools/lint/verify-module-shape.ts', '--root', copy]);
  tsx('ratchet', ['tools/lint/ratchet.ts', '--root', copy]);
  run('typecheck core', rootBin('tsc'), [], 'packages/core');

  const e2eProject = join(copy, 'packages/testing/tsconfig.scaffold.json');
  writeFileSync(
    e2eProject,
    JSON.stringify({
      extends: './tsconfig.json',
      compilerOptions: { noEmit: true },
      include: ['src/*.ts', `src/__tests__/${MODULE}.e2e.test.ts`],
    }),
  );
  run('typecheck e2e', rootBin('tsc'), ['-p', e2eProject], 'packages/testing');

  run(
    'generated unit test',
    coreBin('vitest'),
    ['run', `src/${DOMAIN}/${MODULE}/__tests__`],
    'packages/core',
  );
  run('copy migrations', process.execPath, ['scripts/copy-drizzle.mjs'], 'packages/core');
  run(
    'generated e2e test',
    join(copy, 'packages/testing/node_modules/.bin/vitest'),
    ['run', `src/__tests__/${MODULE}.e2e.test.ts`],
    'packages/testing',
  );
  tsx('catalog', ['tools/gen/gen-catalog.ts', copy]);
  assertRoutesInCatalog();

  console.log(`\n=== test:scaffold PASSED in ${Math.round((Date.now() - started) / 1000)}s ===`);
} catch (error) {
  console.error(`\n=== test:scaffold FAILED: ${(error as Error).message} ===`);
  process.exitCode = 1;
} finally {
  if (keep) {
    console.log(`kept ${copy}`);
  } else {
    rmSync(copy, { recursive: true, force: true });
  }
}
