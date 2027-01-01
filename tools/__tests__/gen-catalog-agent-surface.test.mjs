import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), '../gen/gen-catalog.ts');

function generate(files) {
  const root = mkdtempSync(join(tmpdir(), 'gen-catalog-'));
  try {
    for (const [path, contents] of Object.entries(files)) {
      mkdirSync(join(root, dirname(path)), { recursive: true });
      writeFileSync(join(root, path), contents);
    }
    const result = spawnSync('pnpm', ['exec', 'tsx', script, root], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return {
      catalog: JSON.parse(readFileSync(join(root, 'docs', 'catalog.json'), 'utf8')),
      stderr: result.stderr,
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const moduleFiles = {
  'packages/core/src/demo/index.ts': 'export {};\n',
  'packages/core/src/demo/plugin.ts': 'export default {};\n',
  'packages/core/src/demo/contract/agent-tools.ts': `
export const lookup = defineMcpTool({
  // a leading comment must not hide the key
  id: 'demo.lookup',
  title: 'Demo lookup',
  description: 'Reads one demo record, ' + "nothing else.",
  class: 'read',
  schemaVersion: 2,
  iam: { resource: 'player', action: 'view' },
  inputSchema: z.object({ code: z.string().regex(/^[^}]{1,8}$/), note: z.string().max(5) }),
  outputSchema: z.object({ id: z.string() }),
  redact: { allow: ['id'] },
  errors: ['demo_missing'],
});

export const apply = defineActionType({
  id: 'demo_apply',
  title: \`Apply demo\`,
  description: 'Applies it, idempotently.',
  schemaVersion: 1,
  iam: { resource: 'tag', action: 'create' },
  reversible: false,
  payloadSchema: z.object({ playerId: UuidSchema }).superRefine((v, ctx) => {
    if (/[{]/.test(String(v.playerId))) {
      ctx.addIssue({ code: 'custom', message: 'no braces' });
    }
  }),
  errors: [],
});

export const reward = defineActionType({
  id: 'demo_reward',
  title: 'Reward demo',
  description: 'Grants the player something.',
  schemaVersion: 1,
  iam: { resource: 'tag', action: 'create' },
  reversible: true,
  benefitsPlayer: true,
  payloadSchema: z.object({ playerId: UuidSchema }),
  errors: [],
});

export const tagging = defineActionType({
  id: 'demo_tag',
  title: 'Tag demo',
  description: 'Tags the player.',
  schemaVersion: 1,
  iam: { resource: 'tag', action: 'create' },
  reversible: true,
  // The first tags are a benefit, the last a protection.
  benefitsPlayerWhen: {
    field: 'tagKey',
    values: [
      'vip', // a comment, between two values
      "gold,plus",
    ],
  },
  distinctBy: 'tagKey',
  payloadSchema: z.object({ playerId: UuidSchema, tagKey: z.enum(['vip', 'gold,plus', 'high_risk']) }),
  errors: [],
});

export const computed = defineActionType({
  id: 'demo_computed',
  title: 'Computed demo',
  description: 'Declares its fields from constants.',
  schemaVersion: 1,
  iam: { resource: 'tag', action: 'create' },
  reversible: true,
  benefitsPlayerWhen: VIP_ONLY,
  distinctBy: TAG_FIELD,
  payloadSchema: z.object({ playerId: UuidSchema, tagKey: z.enum(['vip']) }),
  errors: [],
});

export const dynamic = defineMcpTool({ id: TOOL_ID, title: 'x' });
`,
  'packages/core/src/demo/__tests__/fake.test.ts': `
defineMcpTool({ id: 'test.only', title: 'ignored' });
`,
};

test('catalogues tool and action-type literals with their IAM and flags', () => {
  const { catalog } = generate(moduleFiles);
  assert.deepEqual(catalog.agentTools, [
    {
      id: 'demo.lookup',
      module: 'demo',
      file: 'packages/core/src/demo/contract/agent-tools.ts',
      title: 'Demo lookup',
      description: 'Reads one demo record, nothing else.',
      schemaVersion: 2,
      iam: { resource: 'player', action: 'view' },
      class: 'read',
    },
  ]);
  assert.deepEqual(catalog.agentActions, [
    {
      id: 'demo_apply',
      module: 'demo',
      file: 'packages/core/src/demo/contract/agent-tools.ts',
      title: 'Apply demo',
      description: 'Applies it, idempotently.',
      schemaVersion: 1,
      iam: { resource: 'tag', action: 'create' },
      reversible: false,
      benefitsPlayer: false,
      benefitsPlayerWhen: null,
      distinctBy: null,
    },
    {
      id: 'demo_computed',
      module: 'demo',
      file: 'packages/core/src/demo/contract/agent-tools.ts',
      title: 'Computed demo',
      description: 'Declares its fields from constants.',
      schemaVersion: 1,
      iam: { resource: 'tag', action: 'create' },
      reversible: true,
      benefitsPlayer: false,
      benefitsPlayerWhen: null,
      distinctBy: null,
    },
    {
      id: 'demo_reward',
      module: 'demo',
      file: 'packages/core/src/demo/contract/agent-tools.ts',
      title: 'Reward demo',
      description: 'Grants the player something.',
      schemaVersion: 1,
      iam: { resource: 'tag', action: 'create' },
      reversible: true,
      benefitsPlayer: true,
      benefitsPlayerWhen: null,
      distinctBy: null,
    },
    {
      id: 'demo_tag',
      module: 'demo',
      file: 'packages/core/src/demo/contract/agent-tools.ts',
      title: 'Tag demo',
      description: 'Tags the player.',
      schemaVersion: 1,
      iam: { resource: 'tag', action: 'create' },
      reversible: true,
      benefitsPlayer: false,
      benefitsPlayerWhen: { field: 'tagKey', values: ['vip', 'gold,plus'] },
      distinctBy: 'tagKey',
    },
  ]);
});

test('catalogues a payload declaration that is not a literal as absent, and says so', () => {
  const { catalog, stderr } = generate(moduleFiles);
  const computed = catalog.agentActions.find((action) => action.id === 'demo_computed');
  assert.equal(computed?.benefitsPlayerWhen, null);
  assert.equal(computed?.distinctBy, null);
  assert.match(stderr, /demo_computed: benefitsPlayerWhen is not a literal - catalogued as absent/);
  assert.match(stderr, /demo_computed: distinctBy is not a literal - catalogued as absent/);
});

test('skips a definition whose id is not a literal, and says so', () => {
  const { catalog, stderr } = generate(moduleFiles);
  assert.equal(
    catalog.agentTools.some((t) => t.title === 'x'),
    false,
  );
  assert.match(stderr, /defineMcpTool\(\{\.\.\.\}\) without a literal id - skipped/);
});

const trickyFiles = {
  'packages/core/src/demo/index.ts': 'export {};\n',
  'packages/core/src/demo/plugin.ts': 'export default {};\n',
  'packages/core/src/demo/contract/agent-tools.ts': `
/**
 * Example for authors, not a registration: defineActionType({ id: 'doc_example', title: 'x' })
 */
// defineMcpTool({ id: 'line.comment', title: 'x' })
export const generic = defineMcpTool<typeof In, typeof Out>({
  id: 'demo.generic',
  title: 'Generic',
  description: 'Explicit type arguments.',
  class: 'read',
  schemaVersion: 1,
  iam: { resource: 'player', action: 'view' },
  inputSchema: z.object({
    code: z.string().max(8).refine((s) => /[}]/.test(s) === false),
    tag: z.string().max(8).refine((s) => {
      return /["}]/.test(s) === false;
    }),
  }),
  outputSchema: z.object({ id: z.string() }),
  redact: { allow: ['id'] },
  errors: [],
});

export const after = defineActionType({
  id: 'demo_after',
  title: 'After',
  description: 'Parsed after the tricky tool.',
  schemaVersion: 3,
  iam: { resource: 'tag', action: 'create' },
  reversible: true,
  payloadSchema: z.object({ playerId: UuidSchema }),
  errors: [],
});
`,
  'packages/core/src/demo/contract/broken.ts': `export const broken = defineMcpTool({ id: 'demo.broken', title: 'x',\n`,
};

test('ignores examples in comments and reads generic calls and literals holding regexes', () => {
  const { catalog, stderr } = generate(trickyFiles);
  assert.deepEqual(
    catalog.agentTools.map((t) => t.id),
    ['demo.generic'],
  );
  assert.deepEqual(
    catalog.agentActions.map((a) => [a.id, a.schemaVersion, a.reversible]),
    [['demo_after', 3, true]],
  );
  assert.match(stderr, /broken\.ts: defineMcpTool\(\{\.\.\.\}\) could not be parsed - skipped/);
});

test('lists events registered in domainEventSchemas, not only literal emits', () => {
  const { catalog } = generate({
    ...moduleFiles,
    'packages/core/src/demo/service.ts': "bus.emit('demo.literal', {});\n",
    'packages/core/src/contracts/schemas/events.ts': `
export const domainEventSchemas = {
  'wallet.withdrawal.requested': walletTxnBase
    .extend({ playerId: UuidSchema.nullable() }),
  // 'commented.out': z.object({}),
  'promo.bonus.granted': z.object({ nested: z.object({ 'inner.key': z.string() }) }),
};

export const domainEventVersions = { 'not.an.event': 2 };
`,
  });
  assert.deepEqual(catalog.events, [
    'demo.literal',
    'promo.bonus.granted',
    'wallet.withdrawal.requested',
  ]);
});

test('names an adapter by its token type and lists its members', () => {
  const { catalog } = generate({
    ...moduleFiles,
    'packages/core/src/contracts/adapters/demo-commands.ts': `
export type DemoHoldArgs = { userId: string };

export type DemoCommands = {
  /** A doc line that mentions nested: values. */
  placeHold(tx: unknown, args: DemoHoldArgs): Promise<void>;
  readonly limit: number;
  release?: (userId: string) => Promise<void>;
  nested: {
    inner(): void;
  };
};

export const DEMO_COMMANDS: Token<DemoCommands> = createToken('DEMO_COMMANDS');
`,
    'packages/core/src/contracts/adapters/demo-reader.ts': `
export type DemoRow = { id: string; createdAt: Date };

export type DemoReader = {
  find(id: string): Promise<DemoRow | null>;
  find(ids: string[]): Promise<DemoRow[]>;
};

export const DEMO_READER = createToken<DemoReader>('DEMO_READER');
`,
  });
  assert.deepEqual(
    catalog.adapters.map(({ category, interface: iface, methods, token }) => ({
      category,
      iface,
      methods,
      token,
    })),
    [
      {
        category: 'demo-commands',
        iface: 'DemoCommands',
        methods: ['placeHold', 'limit', 'release', 'nested'],
        token: 'DEMO_COMMANDS',
      },
      { category: 'demo-reader', iface: 'DemoReader', methods: ['find'], token: 'DEMO_READER' },
    ],
  );
});

test('an empty repo yields empty agent sections', () => {
  const { catalog } = generate({ 'README.md': '# empty\n' });
  assert.deepEqual(catalog.agentTools, []);
  assert.deepEqual(catalog.agentActions, []);
});

test('catalogues routes of a sub-router imported from a sibling file', () => {
  const { catalog } = generate({
    ...moduleFiles,
    'packages/core/src/demo/router/index.ts': `
import { createItemsRouter } from './items.router.js';

export function createDemoRouter(demo: DemoService) {
  return os.router({
    ping: os.ping.handler(() => demo.ping()),
    admin: {
      items: createItemsRouter(demo),
    },
    last: os.last.handler(() => demo.last()),
  });
}
`,
    'packages/core/src/demo/router/items.router.ts': `
export function createItemsRouter(demo: DemoService) {
  return {
    list: os.admin.items.list.handler(() => demo.items()),
    tags: {
      add: os.admin.items.tags.add.handler(() => demo.addTag()),
    },
  };
}
`,
  });
  assert.deepEqual(catalog.modules.find(({ id }) => id === 'demo').routes, [
    'demo.admin.items.list',
    'demo.admin.items.tags.add',
    'demo.last',
    'demo.ping',
  ]);
});
