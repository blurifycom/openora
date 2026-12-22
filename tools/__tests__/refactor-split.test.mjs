import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const tools = join(dirname(fileURLToPath(import.meta.url)), '../refactor');
const repoRoot = join(tools, '../..');
const SERVICE = 'pkg/src/shop/shop.service.ts';

const FILES = {
  'pkg/package.json': JSON.stringify({ name: '@demo/pkg', type: 'module' }),
  'pkg/tsconfig.json': JSON.stringify({
    compilerOptions: {
      module: 'nodenext',
      moduleResolution: 'nodenext',
      target: 'es2023',
      strict: true,
      noEmit: true,
      types: [],
    },
    include: ['src'],
  }),
  [SERVICE]: `export type Item = { id: string; price: number };

const TAX = 2;

function withTax(price: number) {
  return price * TAX;
}

export class ShopService {
  constructor(private readonly items: Item[]) {}

  private get cheapest() {
    return this.items.toSorted((a, b) => a.price - b.price)[0];
  }

  findItem(id: string) {
    return this.items.find((item) => item.id === id);
  }

  priceOf(id: string) {
    const item = this.findItem(id) ?? this.cheapest;
    return item ? withTax(item.price) : 0;
  }

  currency() {
    return 'EUR';
  }
}
`,
  'pkg/src/shop/router.ts': `import { ShopService } from './shop.service.js';

export function route(shop: ShopService) {
  return [shop.priceOf('a'), shop.currency()];
}

export const main = () => route(new ShopService([]));
`,
};

const MANIFEST = {
  package: 'pkg',
  module: 'src/shop',
  classes: [{ file: 'src/shop/shop.service.ts', class: 'ShopService', deps: 'ShopDeps' }],
  moves: {
    'src/shop/shop.service.ts': {
      'src/shop/shared/deps.ts': ['ShopDeps'],
      'src/shop/item/find-item.ts': ['Item', 'cheapest', 'findItem'],
      'src/shop/price/price-of.ts': ['TAX', 'withTax', 'priceOf', 'currency'],
    },
  },
  rewritten: ['main', 'route'],
};

function workspace(files = FILES, manifest = MANIFEST) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'refactor-split-')));
  const write = (path, contents) => {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  };
  Object.entries(files).forEach(([path, contents]) => write(path, contents));
  write('.oxfmtrc.json', JSON.stringify({ singleQuote: true }));
  write('manifest.json', JSON.stringify(manifest));
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  git('init', '-q');
  git('add', '-A');
  git(
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@example.test',
    'commit',
    '-qm',
    'base',
    '--no-verify',
  );
  const run = (script) => {
    const result = spawnSync(
      join(repoRoot, 'node_modules/.bin/tsx'),
      [join(tools, script), 'manifest.json'],
      {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, PATH: `${join(repoRoot, 'node_modules/.bin')}:${process.env.PATH}` },
      },
    );
    return { code: result.status, output: result.stdout + result.stderr };
  };
  return {
    run,
    write,
    has: (path) => existsSync(join(root, path)),
    read: (path) => readFileSync(join(root, path), 'utf8'),
    typecheck: () =>
      spawnSync(join(repoRoot, 'node_modules/.bin/tsc'), ['-p', join(root, 'pkg')], {
        encoding: 'utf8',
      }).stdout,
    remove: () => rmSync(root, { recursive: true, force: true }),
  };
}

test('splits a class into files of functions that still compile', () => {
  const demo = workspace();
  const { code, output } = demo.run('split.ts');
  assert.equal(code, 0, output);
  assert.equal(demo.typecheck(), '');
  assert.equal(demo.has(SERVICE), false);
  assert.match(
    demo.read('pkg/src/shop/item/find-item.ts'),
    /export function findItem\(deps: ShopDeps, id/,
  );
  assert.match(demo.read('pkg/src/shop/price/price-of.ts'), /\?\? cheapest\(deps\)/);
  assert.match(demo.read('pkg/src/shop/price/price-of.ts'), /export function currency\(\)/);
  assert.match(demo.read('pkg/src/shop/router.ts'), /\[priceOf\(shop, 'a'\), currency\(\)\]/);
  demo.remove();
});

test('the pure-move check accepts the split and names a changed body', () => {
  const demo = workspace();
  demo.run('split.ts');
  const clean = demo.run('pure-move.ts');
  assert.equal(clean.code, 0, clean.output);
  const path = 'pkg/src/shop/price/price-of.ts';
  demo.write(path, demo.read(path).replace('TAX = 2', 'TAX = 3'));
  const dirty = demo.run('pure-move.ts');
  assert.equal(dirty.code, 1);
  assert.match(dirty.output, /changed\s+TAX/);
  demo.remove();
});

test('a method passed as a value stops the split before any file is written', () => {
  const demo = workspace({
    ...FILES,
    'pkg/src/shop/router.ts': `import type { ShopService } from './shop.service.js';

export const handler = (shop: ShopService) => shop.priceOf;
`,
  });
  const { code, output } = demo.run('split.ts');
  assert.equal(code, 1);
  assert.match(output, /router\.ts:3 shop\.priceOf is passed as a value/);
  assert.equal(demo.has('pkg/src/shop/item/find-item.ts'), false);
  demo.remove();
});
