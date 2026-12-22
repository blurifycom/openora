import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), '../gen/gen-catalog.ts');
const MODULE = 'packages/core/src/demo';
const EVENTS = 'packages/core/src/contracts/schemas';

function generate(files) {
  const root = mkdtempSync(join(tmpdir(), 'gen-catalog-split-'));
  try {
    for (const [path, contents] of Object.entries(files)) {
      mkdirSync(join(root, dirname(path)), { recursive: true });
      writeFileSync(join(root, path), contents);
    }
    const result = spawnSync('pnpm', ['exec', 'tsx', script, root], { encoding: 'utf8' });
    const catalog =
      result.status === 0
        ? JSON.parse(readFileSync(join(root, 'docs', 'catalog.json'), 'utf8'))
        : null;
    return { status: result.status, output: result.stdout + result.stderr, catalog };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const shared = {
  [`${MODULE}/plugin.ts`]: 'export default {};\n',
  [`${MODULE}/router/internal-ports.router.ts`]:
    'export const createInternalRouter = () => os.router({ hidden: os.hidden.handler(() => 1) });\n',
};

const flat = {
  ...shared,
  [`${EVENTS}/events.ts`]: `export const domainEventSchemas = {
  'demo.deposit.made': z.object({ amount: z.string() }),
  'demo.withdrawal.made': z.object({ amount: z.string() }),
} as const;
`,
  [`${MODULE}/schema/index.ts`]: `export const deposit = pgTable('demo_deposit', {});
export const withdrawal = pgTable(
  'demo_withdrawal', {});
`,
  [`${MODULE}/router/index.ts`]: `export function createDemoRouter(svc) {
  const os = implement(demoContract).$context();
  return os.router({
    balance: os.balance.handler(() => ({ nested: true })),
    listDeposits: os.listDeposits.handler(() => svc.list()),
    admin: {
      withdrawals: {
        approve: os.admin.withdrawals.approve.handler(() => svc.approve()),
        list: os.admin.withdrawals.list.handler(() => svc.list()),
      },
    },
  });
}
`,
};

const split = {
  ...shared,
  [`${EVENTS}/events/index.ts`]: `import { depositEvents } from './deposit.js';
import { withdrawalEvents } from './withdrawal.js';
export const domainEventSchemas = { ...withdrawalEvents, ...depositEvents } as const;
`,
  [`${EVENTS}/events/deposit.ts`]: `export const depositEvents = { 'demo.deposit.made': z.object({}) };
`,
  [`${EVENTS}/events/withdrawal.ts`]: `export const withdrawalEvents = {
  'demo.withdrawal.made': z.object({}),
};
`,
  [`${MODULE}/schema/index.ts`]: `export * from './withdrawal.js';\nexport * from './deposit.js';\n`,
  [`${MODULE}/schema/deposit.ts`]: `export const deposit = pgTable('demo_deposit', {});\n`,
  [`${MODULE}/schema/withdrawal.ts`]: `export const withdrawal = pgTable('demo_withdrawal', {});\n`,
  [`${MODULE}/router/index.ts`]: `import { createDepositRouter } from './deposit.router.js';
import { createWithdrawalRouter as withdrawalRouter } from './withdrawal.router.js';
export function createDemoRouter(deps) {
  const os = implement(demoContract).$context();
  const withdrawals = withdrawalRouter(os, deps);
  return os.router({
    ...createDepositRouter(os, deps),
    admin: { withdrawals },
  });
}
`,
  [`${MODULE}/router/deposit.router.ts`]: `export const createDepositRouter = (os, deps) => ({
  listDeposits: os.listDeposits.handler(() => listDeposits(deps)),
  balance: os.balance.handler(() => ({ nested: true })),
});
`,
  [`${MODULE}/router/withdrawal.router.ts`]: `export function createWithdrawalRouter(os, deps) {
  const admin = os.admin.withdrawals;
  return admin.router({
    list: admin.list.handler(() => {
      return list(deps);
    }),
    approve: admin.approve.handler(() => approve(deps)),
  });
}
`,
};

test('a module split into group files gives the same catalog as the flat one', () => {
  const before = generate(flat);
  const after = generate(split);
  assert.equal(before.status, 0, before.output);
  assert.equal(after.status, 0, after.output);
  assert.deepEqual(before.catalog.modules, [
    {
      id: 'demo',
      group: 'demo',
      tables: ['demo_deposit', 'demo_withdrawal'],
      routes: [
        'demo.admin.withdrawals.approve',
        'demo.admin.withdrawals.list',
        'demo.balance',
        'demo.listDeposits',
      ],
    },
  ]);
  assert.deepEqual(before.catalog.events, ['demo.deposit.made', 'demo.withdrawal.made']);
  assert.deepEqual(after.catalog, before.catalog);
});

test('a group router that index does not compose fails instead of losing its routes', () => {
  const { status, output } = generate({
    ...split,
    [`${MODULE}/router/swap.router.ts`]:
      'export const createSwapRouter = (os) => ({ swap: os.swap.handler(() => 1) });\n',
  });
  assert.notEqual(status, 0);
  assert.match(output, /swap\.router\.ts is not composed by router\/index\.ts/);
});

test('a router entry the generator cannot follow fails instead of losing its routes', () => {
  const { status, output } = generate({
    ...flat,
    [`${MODULE}/router/index.ts`]:
      'export const createDemoRouter = (deps) => os.router({ swap: deps.swapRouter });\n',
  });
  assert.notEqual(status, 0);
  assert.match(output, /cannot follow the routes of .*deps\.swapRouter/);
});
