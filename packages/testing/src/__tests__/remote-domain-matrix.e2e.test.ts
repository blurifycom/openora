import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { WALLET_COMMANDS, WALLET_READER } from '@openora/core/contracts';
import { loadExtensions, type PluginEntry, type RemoteDomain } from '@openora/core/server';
import { servicesByHome } from '@openora/core/testing';
import { bootTestApp, setupTestDb, TESTING_ENTRIES, type TestApp, type TestDb } from '../index.js';

const SERVICES = ['money', 'platform'] as const;
type ServiceName = (typeof SERVICES)[number];
const MONEY_HOME = [
  'wallet',
  'gaming',
  'betting',
  'bonus',
  'lobby',
  'gamification',
  'exchange-rate',
  'testing-wallet-dependent',
];
const WALLET_DEPENDENT: PluginEntry = {
  id: 'testing-wallet-dependent',
  path: fileURLToPath(new URL('../test-wallet-dependent-plugin.ts', import.meta.url)),
};
const REMOTE_MONEY_URL = 'http://127.0.0.1:9';

let plugins: PluginEntry[];
const opened: { app?: TestApp; db?: TestDb }[] = [];

function placement(remote: readonly RemoteDomain[], strand: readonly string[] = []) {
  return servicesByHome([...TESTING_ENTRIES, ...plugins, WALLET_DEPENDENT], {
    services: SERVICES,
    homeOf: (id): ServiceName =>
      strand.includes(id) ? 'platform' : MONEY_HOME.includes(id) ? 'money' : 'platform',
    remote,
  });
}

async function withEnv<T>(vars: Record<string, string | undefined>, run: () => Promise<T>) {
  const previous = Object.fromEntries(Object.keys(vars).map((key) => [key, process.env[key]]));
  const apply = (values: Record<string, string | undefined>) => {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  };
  apply(vars);
  try {
    return await run();
  } finally {
    apply(previous);
  }
}

async function boot(
  name: ServiceName | null,
  env: Record<string, string | undefined>,
  remote: readonly RemoteDomain[] = [],
  strand: readonly string[] = [],
) {
  const slot: { app?: TestApp; db?: TestDb } = {};
  opened.push(slot);
  slot.db = await setupTestDb();
  slot.app = await withEnv(
    {
      SERVICE_NAME: name ?? undefined,
      REALTIME_NAMESPACE: 'remote-domain-matrix-e2e',
      INTERNAL_API_SECRETS: 's'.repeat(32),
      CHAT_SERVICE_URL: undefined,
      MONEY_SERVICE_URL: undefined,
      ...env,
    },
    () =>
      bootTestApp({
        plugins: [...plugins, WALLET_DEPENDENT],
        ...(name ? { service: placement(remote, strand).select(name) } : {}),
        databaseUrl: slot.db!.url,
      }),
  );
  return slot.app;
}

const status = async (app: TestApp, path: string) => (await app.app.request(path)).status;

beforeAll(async () => {
  plugins = await loadExtensions();
}, 120_000);

afterEach(async () => {
  const slots = opened.splice(0);
  for (const { app } of slots) {
    await app?.close();
  }
  for (const { db } of slots) {
    await db?.dispose();
  }
});

describe('a money domain reached remotely', () => {
  it('refuses the money home service when MONEY_SERVICE_URL is set', async () => {
    await expect(boot('money', { MONEY_SERVICE_URL: REMOTE_MONEY_URL }, ['money'])).rejects.toThrow(
      /Service "money" is home to the money modules, but MONEY_SERVICE_URL is set/,
    );
  }, 120_000);

  it('refuses a non-home service without MONEY_SERVICE_URL', async () => {
    await expect(boot('platform', {}, ['money'])).rejects.toThrow(
      /Service "platform" reaches money remotely, but MONEY_SERVICE_URL is not set/,
    );
  }, 120_000);

  it('loads money-remote and no wallet in a non-home service with the URL', async () => {
    const platform = await boot('platform', { MONEY_SERVICE_URL: REMOTE_MONEY_URL }, ['money']);
    expect(await status(platform, '/wallet/balance')).toBe(404);
    expect(platform.container.has(WALLET_READER)).toBe(true);
    expect(platform.container.has(WALLET_COMMANDS)).toBe(false);
  }, 120_000);

  it('refuses MONEY_SERVICE_URL when the domain is not declared remote', async () => {
    await expect(boot('platform', { MONEY_SERVICE_URL: REMOTE_MONEY_URL })).rejects.toThrow(
      /MONEY_SERVICE_URL is set, but defineServices does not reach money remotely/,
    );
  }, 120_000);

  it('keeps a monolith with MONEY_SERVICE_URL reaching money through money-remote', async () => {
    const monolith = await boot(null, { MONEY_SERVICE_URL: REMOTE_MONEY_URL });
    expect(await status(monolith, '/wallet/balance')).toBe(404);
    expect(monolith.container.has(WALLET_READER)).toBe(true);
    expect(monolith.container.has(WALLET_COMMANDS)).toBe(false);
  }, 120_000);

  it('refuses a home module that depends on a dropped remote root and says which', async () => {
    await expect(
      boot(
        'platform',
        { MONEY_SERVICE_URL: REMOTE_MONEY_URL },
        ['money'],
        ['testing-wallet-dependent'],
      ),
    ).rejects.toThrow(
      /Service "platform" is home to testing-wallet-dependent, which depends on the money modules it reaches remotely\. Place each on the home service of the domain it depends on\./,
    );
  }, 120_000);
});
