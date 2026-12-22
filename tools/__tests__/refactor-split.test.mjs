import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tsImport } from 'tsx/esm/api';

const { compareBodies } = await tsImport('../refactor/bodies.ts', import.meta.url);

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

const PRICE = 'pkg/src/shop/price/price-of.ts';
const ROUTER = 'pkg/src/shop/router.ts';

const ROUNDING = {
  'pkg/src/shop/round-up.ts': 'export const round = (value: number) => Math.ceil(value);\n',
  'pkg/src/shop/round-down.ts': 'export const round = (value: number) => Math.floor(value);\n',
  [ROUTER]: `import { round } from './round-down.js';
import { ShopService } from './shop.service.js';

export enum Scale {
  Money = 18,
}

export function route(shop: ShopService) {
  return round(shop.priceOf('a')) * Scale.Money;
}
`,
};

function workspace(files = FILES, manifest = MANIFEST) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'refactor-split-')));
  const write = (path, contents) => {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  };
  Object.entries(files).forEach(([path, contents]) => write(path, contents));
  const edit = (path, from, to) => {
    const text = readFileSync(join(root, path), 'utf8');
    assert.ok(text.includes(from), `${path} has no ${from}`);
    writeFileSync(join(root, path), text.replace(from, to));
  };
  write('.oxfmtrc.json', JSON.stringify({ singleQuote: true }));
  write('manifest.json', JSON.stringify(manifest));
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  git('init', '-q');
  const commit = () => {
    git('add', '-A');
    const author = ['-c', 'user.name=t', '-c', 'user.email=t@example.test'];
    git(...author, 'commit', '-qm', 'step', '--no-verify');
  };
  commit();
  const run = (script, ...args) => {
    const result = spawnSync(
      join(repoRoot, 'node_modules/.bin/tsx'),
      [join(tools, script), 'manifest.json', ...args],
      { cwd: root, encoding: 'utf8' },
    );
    return { code: result.status, output: result.stdout + result.stderr };
  };
  return {
    run,
    write,
    edit,
    move: (from, to) => renameSync(join(root, from), join(root, to)),
    commit,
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

test('the pure-move check accepts the split before and after its commit', () => {
  const demo = workspace();
  demo.run('split.ts');
  const loose = demo.run('pure-move.ts');
  assert.equal(loose.code, 0, loose.output);
  demo.commit();
  const committed = demo.run('pure-move.ts', 'HEAD~1', 'HEAD');
  assert.equal(committed.code, 0, committed.output);
  demo.remove();
});

const HAND_EDITS = [
  ['a changed constant', PRICE, 'TAX = 2', 'TAX = 3', /changed {2}TAX/],
  ['a swapped import', ROUTER, 'round-down', 'round-up', /edited {2}pkg\/src\/shop\/router\.ts/],
  ['a changed enum', ROUTER, 'Money = 18', 'Money = 2', /changed {2}Scale/],
  ['a dropped export', PRICE, 'export function currency', 'function currency', /edited/],
  ['a changed receiver', PRICE, 'findItem(deps, id)', 'findItem({ items: [] }, id)', /priceOf/],
];

for (const [title, path, from, to, expected] of HAND_EDITS) {
  test(`the pure-move check rejects ${title}`, () => {
    const demo = workspace({ ...FILES, ...ROUNDING }, { ...MANIFEST, rewritten: [] });
    demo.run('split.ts');
    demo.edit(path, from, to);
    const { code, output } = demo.run('pure-move.ts');
    assert.equal(code, 1, output);
    assert.match(output, expected);
    demo.remove();
  });
}

test('a deprecated tag moves with its declaration and the check notices when it is lost', () => {
  const tag = '/** @deprecated Use `priceOf`. */';
  const demo = workspace({
    ...FILES,
    [SERVICE]: FILES[SERVICE].replace('function withTax', `${tag}\nfunction withTax`),
  });
  demo.run('split.ts');
  assert.match(demo.read(PRICE), /@deprecated Use `priceOf`\. \*\/\n(export )?function withTax/);
  assert.equal(demo.run('pure-move.ts').code, 0);
  demo.edit(PRICE, `${tag}\n`, '');
  const { code, output } = demo.run('pure-move.ts');
  assert.equal(code, 1, output);
  assert.match(output, /changed {2}withTax/);
  demo.remove();
});

test('a listed file is shown to the reader instead of failing the check', () => {
  const demo = workspace({ ...FILES, ...ROUNDING }, { ...MANIFEST, rewritten: [ROUTER, 'Scale'] });
  demo.run('split.ts');
  demo.edit(ROUTER, 'Money = 18', 'Money = 2');
  const { code, output } = demo.run('pure-move.ts');
  assert.equal(code, 0, output);
  assert.match(output, /read by hand:[\s\S]*-\s+Money = 18,[\s\S]*\+\s+Money = 2,/);
  demo.remove();
});

test('a default export is listed by its path and the word default', () => {
  const plugin = 'pkg/src/shop/plugin.ts';
  const files = { ...FILES, [plugin]: "export default { id: 'shop', version: 1 };\n" };
  for (const [rewritten, expected] of [
    [[...MANIFEST.rewritten, plugin], 1],
    [[...MANIFEST.rewritten, ROUTER, plugin, `${plugin} default`], 0],
  ]) {
    const demo = workspace(files, { ...MANIFEST, rewritten });
    demo.run('split.ts');
    demo.edit(plugin, 'version: 1', 'version: 2');
    const { code, output } = demo.run('pure-move.ts');
    assert.equal(code, expected, output);
    assert.match(output, /changed {2}pkg\/src\/shop\/plugin\.ts default/);
    demo.remove();
  }
});

test('a public name that disappears is a problem unless the plan names it', () => {
  const tsconfig = JSON.parse(FILES['pkg/tsconfig.json']);
  tsconfig.compilerOptions.paths = { '@demo/pkg': ['./src/shop/index.ts'] };
  const demo = workspace({
    ...FILES,
    'pkg/tsconfig.json': JSON.stringify(tsconfig),
    'pkg/src/shop/index.ts': "export { ShopService, type Item } from './shop.service.js';\n",
  });
  demo.run('split.ts');
  const planned = demo.run('pure-move.ts');
  assert.equal(planned.code, 0, planned.output);
  assert.match(planned.output, /read by hand:[\s\S]*lost export {2}@demo\/pkg ShopService/);
  demo.write('pkg/src/shop/index.ts', 'export {};\n');
  assert.match(
    demo.run('pure-move.ts').output,
    /not a pure move:[\s\S]*lost export {2}@demo\/pkg Item/,
  );
  demo.remove();
});

for (const name of ['TAX', 'Math']) {
  test(`a move into a file that binds ${name} itself stops the split`, () => {
    const demo = workspace({
      ...FILES,
      [SERVICE]: FILES[SERVICE].replace('price * TAX', 'Math.floor(price * TAX)'),
      [PRICE]: `const ${name} = { floor: () => 10 };\n\nexport const other = () => ${name};\n`,
    });
    const { code, output } = demo.run('split.ts');
    assert.equal(code, 1);
    assert.match(output, new RegExp(`price-of\\.ts already binds ${name} to something else`));
    assert.equal(demo.has(SERVICE), true);
    demo.remove();
  });
}

test('a listed rename and an edit outside src are shown with their content', () => {
  const [from, to, script] = ['pkg/src/shop/enums.ts', 'pkg/src/shop/shared.ts', 'pkg/bin/use.ts'];
  const files = {
    ...FILES,
    [from]: 'export const LIMIT = 1;\n',
    [script]: 'export const N = 1;\n',
  };
  const demo = workspace(files, { ...MANIFEST, rewritten: [...MANIFEST.rewritten, from, to] });
  demo.run('split.ts');
  demo.move(from, to);
  const renamed = demo.run('pure-move.ts');
  assert.equal(renamed.code, 0, renamed.output);
  assert.match(renamed.output, /-export const LIMIT = 1;[\s\S]*\+export const LIMIT = 1;/);
  demo.edit(script, 'N = 1', 'N = 2');
  const edited = demo.run('pure-move.ts');
  assert.equal(edited.code, 1, edited.output);
  assert.match(edited.output, /changed {2}N/);
  demo.remove();
});

test('field reads and receivers keep their own identity in the body comparison', () => {
  const before = `class Shop { limit = 1; cache = new Map();
    left(limit: number) { return this.limit - limit; }
    other() { return helper(this); }
    get(id: string) { return this.cache?.get(id); } }`;
  const after = (left, other, get) => `
    export function left(deps: ShopDeps, limit: number) { return ${left}; }
    export function other(deps: ShopDeps) { return ${other}; }
    export function get(deps: ShopDeps, id: string) { return ${get}; }`;
  const changed = (...bodies) =>
    compareBodies(new Map([['a.ts', before]]), new Map([['b.ts', after(...bodies)]]), [
      { file: 'a.ts', class: 'Shop', deps: 'ShopDeps' },
    ]).changed.map(({ name }) => name);
  const moved = ['deps.limit - limit', 'helper(deps)', 'deps.cache?.get(id)'];
  assert.deepEqual(changed(...moved), []);
  assert.deepEqual(changed('limit - limit', moved[1], moved[2]), ['left']);
  assert.deepEqual(changed(moved[0], 'helper()', moved[2]), ['other']);
  assert.deepEqual(changed(moved[0], moved[1], 'deps.cache.get(id)'), ['get']);
});

test('a rename applies to the class that plans it, not to a method of the same name elsewhere', () => {
  const plans = [
    { file: 'a.ts', class: 'Door', deps: 'DoorDeps', rename: { close: 'closeDoor' } },
    { file: 'b.ts', class: 'Shop', deps: 'ShopDeps' },
  ];
  const before = new Map([
    ['a.ts', 'class Door { close() { return 1; } }'],
    ['b.ts', 'class Shop { close() { return 2; } }'],
  ]);
  const after = new Map([
    ['a.ts', 'function closeDoor() { return 1; }'],
    ['b.ts', 'function close() { return 2; }'],
  ]);
  assert.deepEqual(compareBodies(before, after, plans), { total: 2, changed: [] });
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

const PORT_FILES = {
  ...FILES,
  [SERVICE]: `import { lateClock } from './clock.js';

export interface Prices {
  priceOf(id: string): number;
  refresh?(at: number): void;
}

export class PriceService implements Prices {
  static readonly NONE = { total: 0 };
  private readonly clock = lateClock();

  constructor(private readonly deps: { items: Map<string, number> }) {}

  priceOf(id: string) {
    return this.deps.items.get(id) ?? PriceService.NONE.total;
  }

  refresh(at: number) {
    this.deps.items.set('at', at + this.clock.now());
  }

  known(ids: readonly string[]) {
    return ids.filter((id) => this.deps.items.has(id));
  }
}
`,
  'pkg/src/shop/clock.ts': `export type LateClock = { now: () => number };

export const lateClock = (): LateClock => ({ now: () => 1 });
`,
  [ROUTER]: `import { type Prices, PriceService } from './shop.service.js';

let current: PriceService | undefined;

export function route(items: Map<string, number>) {
  current ??= new PriceService({ items });
  current.refresh(2);
  const port: Prices = current;
  return [port.priceOf('a'), ...current.known(['a'])];
}
`,
};

const PORT_MANIFEST = {
  ...MANIFEST,
  classes: [
    {
      file: 'src/shop/shop.service.ts',
      class: 'PriceService',
      deps: 'PriceDeps',
      port: 'createPrices',
    },
  ],
  moves: {
    'src/shop/shop.service.ts': {
      'src/shop/price/deps.ts': ['Prices', 'PriceDeps', 'createPriceDeps', 'NONE'],
      'src/shop/price/price-of.ts': ['priceOf', 'refresh', 'known'],
      'src/shop/price/create-prices.ts': ['createPrices'],
    },
  },
  rewritten: [],
};

test('a class behind a port becomes functions and one factory that callers use as the port', () => {
  const demo = workspace(PORT_FILES, PORT_MANIFEST);
  const { code, output } = demo.run('split.ts');
  assert.equal(code, 0, output);
  assert.equal(demo.typecheck(), '');
  const factory = demo.read('pkg/src/shop/price/create-prices.ts');
  assert.match(factory, /createPrices\(input: \{\s*items: Map<string, number>;?\s*\}\)/);
  assert.match(
    factory,
    /Required<Prices> & \{\s*known: \(ids: readonly string\[\]\) => string\[\]/,
  );
  assert.match(factory, /priceOf: \(\.\.\.args\) => priceOf\(deps, \.\.\.args\)/);
  assert.match(demo.read('pkg/src/shop/price/deps.ts'), /clock: LateClock;/);
  const router = demo.read(ROUTER);
  assert.match(router, /current \?\?= createPrices\(\{ items \}\)/);
  assert.match(router, /current\.refresh\(2\)/);
  const proof = demo.run('pure-move.ts');
  assert.equal(proof.code, 0, proof.output);
  demo.remove();
});

test('a class behind a port without a named factory stops the split', () => {
  const [plan] = PORT_MANIFEST.classes;
  const classes = [{ ...plan, port: undefined }];
  const demo = workspace(PORT_FILES, { ...PORT_MANIFEST, classes });
  const { code, output } = demo.run('split.ts');
  assert.equal(code, 1);
  assert.match(output, /name its factory in port, or keep the class/);
  demo.remove();
});

const OPTIONAL_ROUTER = `import { ShopService } from './shop.service.js';

const shops: { main?: ShopService } = {};
const open = () => shops.main;

export async function route() {
  shops.main?.priceOf('a');
  await open()?.priceOf('b');
  const empty = new ShopService([]);
  return [shops.main?.priceOf('c'), empty.priceOf('d')];
}
`;

test('optional calls stay optional and an untyped deps object is checked against its type', () => {
  const demo = workspace({ ...FILES, [ROUTER]: OPTIONAL_ROUTER });
  const { code, output } = demo.run('split.ts');
  assert.equal(code, 0, output);
  assert.equal(demo.typecheck(), '');
  const router = demo.read(ROUTER);
  assert.match(router, /if \(shops\.main\) \{\s*priceOf\(shops\.main, 'a'\);\s*\}/);
  assert.match(router, /const shop = open\(\);\s*if \(shop\) \{\s*await priceOf\(shop, 'b'\);/);
  assert.match(router, /shops\.main && priceOf\(shops\.main, 'c'\)/);
  assert.match(router, /const empty = \{ items: \[\] \} satisfies ShopDeps;/);
  demo.remove();
});

test('the body comparison reads an optional call and a construction the way the split writes them', () => {
  const plans = [{ file: 'a.ts', class: 'Shop', deps: 'ShopDeps' }];
  const service = `class Shop {
    constructor(private readonly items: string[]) {}
    sell(id: string) { return this.items.push(id); }
  }`;
  const sell = 'function sell(deps: ShopDeps, id: string) { return deps.items.push(id); }';
  const changed = (before, after) =>
    compareBodies(
      new Map([
        ['a.ts', service],
        ['c.ts', `function use(shop?: Shop) { ${before} }`],
      ]),
      new Map([
        ['b.ts', sell],
        ['c.ts', `function use(shop?: ShopDeps) { ${after} }`],
      ]),
      plans,
    ).changed.map(({ name }) => name);
  assert.deepEqual(changed("shop?.sell('a');", "if (shop) { sell(shop, 'a'); }"), []);
  assert.deepEqual(changed("shop?.sell('a');", "sell(shop, 'a');"), ['use']);
  assert.deepEqual(changed("return shop?.sell('a');", "return shop && sell(shop, 'a');"), []);
  assert.deepEqual(changed("return shop?.sell('a');", "return other && sell(shop, 'a');"), ['use']);
  const built = 'return new Shop(list);';
  assert.deepEqual(changed(built, 'return { items: list } satisfies ShopDeps;'), []);
  assert.deepEqual(changed(built, 'return { items: rest } satisfies ShopDeps;'), ['use']);
});
