import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const OXLINT = resolve('node_modules/.bin/oxlint');
const PLUGIN = resolve('tools/lint/oxlint-functional-plugin.mjs');
const SERVICE = 'packages/core/src/demo/service/demo.service.ts';

function lint(rule, source, { file = SERVICE, baseline = [], env = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'oxlint-functional-'));
  try {
    writeFileSync(
      join(dir, '.oxlintrc.json'),
      JSON.stringify({ jsPlugins: [PLUGIN], rules: { [`oss-functional/${rule}`]: 'error' } }),
    );
    writeFileSync(join(dir, 'baseline.json'), JSON.stringify({ [rule]: baseline }));
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), source);
    let output;
    try {
      output = execFileSync(OXLINT, ['--format', 'json', file], {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, OPENORA_LINT_BASELINE_FILE: join(dir, 'baseline.json'), ...env },
      });
    } catch (error) {
      output = error.stdout;
    }
    return JSON.parse(output)
      .diagnostics.filter(({ code }) => code === `oss-functional(${rule})`)
      .map(({ message, labels }) => ({ message, line: labels[0].span.line }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const linesOf = (rule, source, options) => lint(rule, source, options).map(({ line }) => line);

const allLines = (source) =>
  source
    .trim()
    .split('\n')
    .map((_, index) => index + 1);

function flagsEveryLine(rule, source) {
  assert.deepEqual(linesOf(rule, source.trim()), allLines(source));
}

function flagsNoLine(rule, source, options) {
  assert.deepEqual(linesOf(rule, source.trim(), options), []);
}

test('no-class flags a class and a class expression and names the factory', () => {
  flagsEveryLine(
    'no-class',
    `
export class OrderService {}
export const Held = class Held {};
export class PaidOrder extends OrderService {}
`,
  );
  const [{ message }] = lint('no-class', 'export class OrderService {}');
  assert.match(message, /createOrderService\(deps\)/);
  assert.match(message, /createCell/);
  assert.match(message, /docs\/standards\/functions\.md/);
});

test('no-class leaves error classes alone', () => {
  flagsNoLine(
    'no-class',
    `
export class OrderClosedError extends Error {}
export class LedgerRefusal extends Error {}
export class OrderNotFoundError extends makeNotFoundError('Order') {}
export class OrderStateError extends createDomainError('ORDER_STATE') {}
`,
  );
});

test('no-let flags every let and var, in a loop head and at module level too', () => {
  flagsEveryLine(
    'no-let',
    `
let started = false;
var old = 1;
export function a(xs: number[]) { for (let i = 0; i < xs.length; i += 1) { use(xs[i]); } }
export function b() { let { x, y: [z] } = read(); return x + z; }
`,
  );
  const messages = lint('no-let', 'let { x, y: [z], ...rest } = read();').map((r) => r.message);
  assert.match(messages[0], /^let x,z,rest can be reassigned/);
  assert.match(messages[0], /foldAsync or walkPages/);
});

test('no-let leaves const and a for of with await alone', () => {
  flagsNoLine(
    'no-let',
    `
export async function pay(rows: Row[]) {
  for (const row of rows) {
    await settle(row);
  }
}
`,
  );
});

test('no-array-mutation flags each method that changes a list in place', () => {
  flagsEveryLine(
    'no-array-mutation',
    `
out.push(1);
out.unshift(1);
out.splice(0, 1);
out.pop();
out.shift();
out.sort();
out.reverse();
out.fill(0);
[...new Set(ids)].sort();
deps.queue?.push(1);
(rows as Row[]).push(row);
row.items!.push(1);
`,
  );
});

test('no-array-mutation names the replacement of the method', () => {
  const [sort, reverse, push] = lint(
    'no-array-mutation',
    'rows.sort();\nrows.reverse();\nrows.push(1);',
  ).map(({ message }) => message);
  assert.match(sort, /toSorted/);
  assert.match(reverse, /toReversed/);
  assert.match(push, /map, filter, flatMap or a spread, or with foldAsync/);
});

test('no-array-mutation trusts a list type or a list literal over the name', () => {
  assert.deepEqual(
    linesOf(
      'no-array-mutation',
      `const history: string[] = [];
history.push('a');
const redis = [];
redis.push('a');
export function add(stream: readonly number[], db: Array<number>) {
  stream.push(1);
  db.push(1);
}
`,
    ),
    [2, 4, 6, 7],
  );
});

test('no-array-mutation leaves streams, routers and database handles alone', () => {
  flagsNoLine(
    'no-array-mutation',
    `
const router = useRouter();
const nav = useRouter();
const body = new Readable();
export class Source extends Readable { _read() { this.push(null); } }
export function go(target: Readable, db: DrizzleDb, sink: AppRouter) {
  router.push('/home');
  nav.push('/home');
  body.push('chunk');
  target.push('chunk');
  db.push('schema');
  sink.push('/home');
  deps.navigation.push('/home');
  deps.responseStream.push('chunk');
  push('event');
  rows.toSorted();
  rows.with(0, 1);
}
`,
  );
});

test('no-property-assignment flags every way to write a member', () => {
  flagsEveryLine(
    'no-property-assignment',
    `
row.total = 1;
row.total += 1;
row.audit ??= {};
row.count++;
--row.count;
rows[0] = 1;
delete row.total;
[row.first] = rows;
({ a: row.a = 1 } = value);
({ a: [first, ...row.rest] } = value);
Object.assign(row, { total: 1 });
for (row.item of rows) { use(row); }
process.env['DATABASE_URL'] = url;
export const counter = { hits: 0, hit() { this.hits += 1; } };
`,
  );
  const [{ message }] = lint('no-property-assignment', 'counts.missing += 1;');
  assert.match(message, /The write to counts\.missing/);
  assert.match(message, /reduce for a running total, foldAsync/);
});

test('no-property-assignment leaves fresh targets, class fields and React refs alone', () => {
  flagsNoLine(
    'no-property-assignment',
    `
const { total, ...rest } = row;
let refusal;
({ refusal } = await check());
Object.assign({}, row, { total: 1 });
Object.assign(new Error('refused'), { code: 1 });
Object.assign(() => 1, { label: 'one' });
export class OrderClosedError extends Error {
  code = 1;
  constructor(id: string) {
    super(id);
    this.code = 2;
    [1].forEach(() => { this.code = 3; });
  }
}
export function useLatest(value: string) {
  const latest = useRef(value);
  latest.current = value;
  const other = React.useRef<string | null>(null);
  other.current = value;
}
`,
  );
});

test('a .current of anything but a React ref is a write', () => {
  assert.deepEqual(
    linesOf('no-property-assignment', 'const state = { current: 1 };\nstate.current = 2;'),
    [2],
  );
});

test('the rules read core source only, without tests, scripts, migrations and the cell', () => {
  const source = 'let a = 1;';
  for (const file of [
    'packages/core/src/demo/__tests__/demo.unit.test.ts',
    'packages/core/src/react/demo.test.tsx',
    'packages/core/src/testing/demo.ts',
    'packages/core/src/scripts/demo.ts',
    'packages/core/src/demo/scripts/demo.ts',
    'packages/core/src/demo/drizzle/migrations/demo.ts',
    'packages/core/src/contracts/cell.ts',
    'packages/testing/src/demo.ts',
    'tools/demo.ts',
  ]) {
    flagsNoLine('no-let', source, { file });
  }
  for (const file of [
    'packages/core/src/react/context/api-client.tsx',
    'packages/core/src/demo/cell.ts',
    'packages/core/src/common/errors/index.ts',
  ]) {
    assert.deepEqual(linesOf('no-let', source, { file }), [1], file);
  }
});

test('a baselined function still fails on one more offender of the same name', () => {
  const pushes = (count) => `export function list() {\n${'  out.push(1);\n'.repeat(count)}}\n`;
  const baseline = [`${SERVICE}:list:out.push`, `${SERVICE}:list:out.push#2`];
  assert.deepEqual(linesOf('no-array-mutation', pushes(2), { baseline }), []);
  assert.deepEqual(linesOf('no-array-mutation', pushes(3), { baseline }), [4]);
  const elsewhere = `${pushes(2)}export function more() { out.push(1); }\n`;
  assert.deepEqual(linesOf('no-array-mutation', elsewhere, { baseline }), [5]);
});
