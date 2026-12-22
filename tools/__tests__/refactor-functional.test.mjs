import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tsImport } from 'tsx/esm/api';

const { hitsOf, rowsOf, tableOf } = await tsImport(
  '../refactor/functional/tally.ts',
  import.meta.url,
);

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../..');
const bin = (name) => join(repoRoot, 'node_modules/.bin', name);
const HOME = 'packages/core/src/shop';
const SERVICE = `${HOME}/shop.service.ts`;
const LISTS = `${HOME}/lists.ts`;

const PROJECT = {
  '.oxfmtrc.json': JSON.stringify({ singleQuote: true }),
  'packages/core/package.json': JSON.stringify({ name: '@demo/core', type: 'module' }),
  'packages/core/tsconfig.json': JSON.stringify({
    compilerOptions: {
      module: 'nodenext',
      moduleResolution: 'nodenext',
      target: 'es2023',
      lib: ['es2023'],
      strict: true,
      noEmit: true,
      types: [],
    },
    include: ['src'],
  }),
};

const SHOP = {
  [SERVICE]: `export type Item = { id: string; price: number };
export type Pricing = { priceOf(id: string): number };

export class ShopService implements Pricing {
  constructor(
    private readonly items: Item[],
    private readonly log: string[],
  ) {}

  private get cheapest() {
    this.log.push('cheapest');
    return this.items[0];
  }

  private find(id: string) {
    this.log.push(\`find \${id}\`);
    return this.items.find((item) => item.id === id);
  }

  priceOf(id: string) {
    const item = this.find(id) ?? this.cheapest;
    return item ? item.price : 0;
  }

  currency() {
    return 'EUR';
  }
}
`,
  [`${HOME}/index.ts`]: `export { ShopService } from './shop.service.js';\n`,
  [`${HOME}/main.ts`]: `import { ShopService } from './index.js';

const log: string[] = [];
const items = [{ id: 'a', price: 3 }];
const shop = new ShopService(items, log);
const describe = (from: ShopService) => [from.priceOf('a'), from.priceOf('b'), from.currency()];
export const result = JSON.stringify([describe(shop), log]);
`,
};

const listsFile = (body) => ({
  [LISTS]: `export type Row = { id: string; rank: number };\n\n${body}\n`,
});

function workspace(files) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'refactor-functional-')));
  Object.entries({ ...PROJECT, ...files }).forEach(([path, contents]) => {
    mkdirSync(join(root, dirname(path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  });
  spawnSync('git', ['init', '-q'], { cwd: root });
  spawnSync('git', ['add', '-A'], { cwd: root });
  return {
    read: (path) => readFileSync(join(root, path), 'utf8'),
    convert: (...args) => {
      const script = join(repoRoot, 'tools/refactor/functional.ts');
      const { status, stderr, stdout } = spawnSync(bin('tsx'), [script, ...args], {
        cwd: root,
        encoding: 'utf8',
      });
      return { code: status, output: stdout + stderr };
    },
    typecheck: () =>
      spawnSync(bin('tsc'), ['-p', join(root, 'packages/core')], { encoding: 'utf8' }).stdout,
    evaluate: (path, name) => {
      const script = `import(${JSON.stringify(join(root, path))}).then((m) => console.log(m.${name}))`;
      return spawnSync(bin('tsx'), ['-e', script], { cwd: root, encoding: 'utf8' }).stdout;
    },
    remove: () => rmSync(root, { recursive: true, force: true }),
  };
}

function withWorkspace(files, check) {
  const demo = workspace(files);
  try {
    check(demo);
  } finally {
    demo.remove();
  }
}

test('turns a class into a factory over plain functions and rewrites its callers', () => {
  withWorkspace(SHOP, (demo) => {
    const before = demo.evaluate(`${HOME}/main.ts`, 'result');
    const { code, output } = demo.convert(HOME);
    assert.equal(code, 0, output);
    assert.equal(demo.typecheck(), '');
    const service = demo.read(SERVICE);
    assert.doesNotMatch(service, /\bclass\b|\bthis\b/);
    assert.match(service, /function find\(deps: ShopServiceDeps, id: string\)/);
    assert.match(service, /find\(deps, id\) \?\? cheapest\(deps\)/);
    assert.match(service, /export function createShopService\(/);
    assert.match(service, /satisfies Pricing/);
    assert.doesNotMatch(service.slice(service.indexOf('return {')), /\bfind\b|cheapest/);
    assert.match(demo.read(`${HOME}/index.ts`), /createShopService, type ShopService/);
    assert.match(demo.read(`${HOME}/main.ts`), /createShopService\(\{ items, log \}\)/);
    assert.match(before, /find b/);
    assert.equal(demo.evaluate(`${HOME}/main.ts`, 'result'), before);
  });
});

test('converts nothing on a second run and writes nothing on a dry run', () => {
  withWorkspace(SHOP, (demo) => {
    assert.match(demo.convert(HOME, '--dry-run').output, /would convert 1, refused 0/);
    assert.equal(demo.read(SERVICE), SHOP[SERVICE]);
    demo.convert(HOME);
    const once = demo.read(SERVICE);
    assert.match(demo.convert(HOME).output, /converted 0, refused 0/);
    assert.equal(demo.read(SERVICE), once);
  });
});

test('drops the instance type of a private class nobody names', () => {
  const files = {
    [SERVICE]: `class Greeter {
  constructor(private readonly name: string) {}
  greet() {
    return this.name;
  }
}

export const greeting = new Greeter('x').greet();
`,
  };
  withWorkspace(files, (demo) => {
    assert.match(demo.convert(SERVICE).output, /converted 1/);
    assert.doesNotMatch(demo.read(SERVICE), /type Greeter =/);
    assert.equal(demo.typecheck(), '');
  });
});

const OUTSIDE_USES = {
  'builds it': 'export const shop = new ShopService([], []);',
  'reads a member of it': 'export const make = ShopService.prototype;',
};

test('refuses a class another package uses and leaves the file alone', async (t) => {
  for (const [name, source] of Object.entries(OUTSIDE_USES)) {
    await t.test(name, () => {
      withWorkspace({ ...SHOP, 'packages/other/src/use.ts': `${source}\n` }, (demo) => {
        assert.match(
          demo.convert(SERVICE).output,
          /another package uses the class: packages\/other\/src\/use\.ts/,
        );
        assert.equal(demo.read(SERVICE), SHOP[SERVICE]);
      });
    });
  }
});

test('a longer class name in another package is not a use', () => {
  const files = {
    ...SHOP,
    'packages/other/src/use.ts': 'export const shop = new ShopServiceMock(MyShopService.name);\n',
  };
  withWorkspace(files, (demo) => {
    assert.match(demo.convert(HOME).output, /converted 1, refused 0/);
  });
});

test('a reserved method name waits for a rename', () => {
  const files = {
    [SERVICE]: `export class Store {
  constructor(private readonly rows: Map<string, number>) {}
  delete(id: string) {
    return this.rows.delete(id);
  }
}
`,
  };
  withWorkspace(files, (demo) => {
    assert.match(demo.convert(SERVICE).output, /pass --rename for delete/);
    assert.equal(demo.read(SERVICE), files[SERVICE]);
    assert.match(demo.convert(SERVICE, '--rename', 'delete=deleteRow').output, /converted 1/);
    assert.match(demo.read(SERVICE), /delete: \(id: string\) => deleteRow\(deps, id\)/);
    assert.equal(demo.typecheck(), '');
  });
});

const REFUSED_CLASSES = {
  'state that changes after construction': [
    `export class A { private count = 0; next() { this.count += 1; return this.count; } }`,
    /field count changes after construction/,
  ],
  'a generic class': [
    `export class A<T> { constructor(private readonly one: T) {} get() { return this.one; } }`,
    /it is generic/,
  ],
  'a class with a parent': [
    `class B { a = 1; }\nexport class A extends B { get() { return 1; } }`,
    /A: it extends a class/,
  ],
  'a static member': [`export class A { static make() { return 1; } }`, /static members/],
  'instanceof on the class': [
    `export class A { get() { return 1; } }\nexport const isA = (x: unknown) => x instanceof A;`,
    /used as a value at src\/shop\/shop\.service\.ts:2/,
  ],
  'a method passed as a value': [
    `export class A {
  constructor(private readonly n: number) {}
  one() { return this.n; }
  all() { return [1].map(this.one); }
}`,
    /method one is passed as a value/,
  ],
  'an instance that hands itself over': [
    `const keep = (x: unknown) => x;\nexport class A { self() { return keep(this); } }`,
    /hands itself over as a value/,
  ],
  'a local that hides a method': [
    `export class A {
  constructor(private readonly n: number) {}
  rate() { return this.n; }
  both() { const rate = this.rate(); return rate; }
}`,
    /a local name hides this\.rate/,
  ],
};

test('refuses a class it cannot convert and leaves the file alone', async (t) => {
  for (const [name, [source, reason]] of Object.entries(REFUSED_CLASSES)) {
    await t.test(name, () => {
      withWorkspace({ [SERVICE]: source }, (demo) => {
        assert.match(demo.convert(SERVICE).output, reason);
        assert.equal(demo.read(SERVICE), source);
      });
    });
  }
});

test('turns filling loops, two-branch lets and sorted copies into expressions', () => {
  const files = listsFile(`export function idsOf(rows: Row[]) {
  const ids: string[] = [];
  for (const row of rows) {
    ids.push(row.id);
  }
  return ids;
}

export function highIds(rows: Row[]) {
  const ids: string[] = [];
  for (const row of rows) {
    if (row.rank > 1) {
      ids.push(row.id);
    }
  }
  return ids;
}

export function label(isBig: boolean) {
  let text: string;
  if (isBig) {
    text = 'big';
  } else {
    text = 'small';
  }
  return text;
}

export const ranked = (rows: Row[]) => [...rows].sort((a, b) => a.rank - b.rank);

const ROWS = [{ id: 'b', rank: 2 }, { id: 'a', rank: 1 }];
export const result = JSON.stringify([idsOf(ROWS), highIds(ROWS), label(true), label(false), ranked(ROWS), ROWS]);`);
  withWorkspace(files, (demo) => {
    const before = demo.evaluate(LISTS, 'result');
    const { output } = demo.convert(LISTS);
    assert.match(output, /converted 4, refused 0/);
    const text = demo.read(LISTS);
    assert.doesNotMatch(text, /\blet\b|\.push\(|\.sort\(|\bfor\b/);
    assert.match(text, /rows\.toSorted\(/);
    assert.match(text, /const text(?:: string)? = isBig \? 'big' : 'small'/);
    assert.equal(demo.typecheck(), '');
    assert.notEqual(before, '');
    assert.equal(demo.evaluate(LISTS, 'result'), before);
  });
});

const KEPT_STATEMENTS = {
  'an awaiting loop': `export async function load(ids: string[], read: (id: string) => Promise<Row>) {
  const rows: Row[] = [];
  for (const id of ids) {
    rows.push(await read(id));
  }
  return rows;
}`,
  'a loop that stops early': `export function untilHigh(rows: Row[]) {
  const ids: string[] = [];
  for (const row of rows) {
    if (row.rank > 1) {
      break;
    }
    ids.push(row.id);
  }
  return ids;
}`,
  'a loop that reads its own list': `export function numbered(rows: Row[]) {
  const ids: string[] = [];
  for (const row of rows) {
    ids.push(row.id + ids.length);
  }
  return ids;
}`,
  'a let written again later': `export function twice(isBig: boolean) {
  let size: number;
  if (isBig) {
    size = 2;
  } else {
    size = 1;
  }
  size += 1;
  return size;
}`,
  'a chain of branches': `export function sizeOf(rank: number) {
  let size: string;
  if (rank > 2) {
    size = 'l';
  } else if (rank > 1) {
    size = 'm';
  } else {
    size = 's';
  }
  return size;
}`,
  'sorting a list the caller owns': `export const sortInPlace = (rows: Row[]) => rows.sort((a, b) => a.rank - b.rank);`,
};

test('keeps statements whose order or meaning would change', async (t) => {
  for (const [name, body] of Object.entries(KEPT_STATEMENTS)) {
    await t.test(name, () => {
      const files = listsFile(body);
      withWorkspace(files, (demo) => {
        assert.match(demo.convert(LISTS).output, /converted 0/);
        assert.equal(demo.read(LISTS), files[LISTS]);
      });
    });
  }
});

test('refuses files outside the functional rules and a rename for a folder', () => {
  withWorkspace(SHOP, (demo) => {
    assert.equal(demo.convert('packages/core/src/testing').code, 2);
    assert.equal(demo.convert(HOME, '--rename', 'find=findItem').code, 2);
    assert.equal(demo.convert(SERVICE, '--rename', 'find').code, 2);
  });
});

test('the report counts hits, conversions and what is left per module', () => {
  const hasPlugin = (path) => path === 'packages/core/src/bank/cash/plugin.ts';
  const cash = 'packages/core/src/bank/cash/service/a.ts';
  const kernel = 'packages/core/src/server/kernel/deep/b.ts';
  const hits = hitsOf(
    new Map([
      ['no-class', new Set([`${cash}:A:A`, `${kernel}:B:B`])],
      ['no-let', new Set([`${cash}:f:x`])],
      ['no-sleep-in-tests', new Set([`${cash}:f`])],
    ]),
  );
  const outcomes = [
    { rule: 'no-class', path: cash, name: 'A' },
    { rule: 'no-class', path: kernel, name: 'B', refusal: 'reserved word, pass --rename for in' },
  ];
  const table = tableOf(rowsOf(hits, outcomes, hasPlugin)).split('\n');
  assert.deepEqual(table.slice(2), [
    '| bank/cash | 1 (1) | 1 | 0 | 0 | 0 | 1 |',
    '| server/kernel | 1 | 0 | 0 | 0 | 1 | 1 |',
    '| total | 2 (1) | 1 | 0 | 0 | 1 | 2 |',
  ]);
});
