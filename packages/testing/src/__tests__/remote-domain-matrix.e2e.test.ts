import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { WALLET_COMMANDS, WALLET_READER } from '@openora/core/contracts';
import { loadExtensions, type PluginEntry, type RemoteDomain } from '@openora/core/server';
import { servicesByHome } from '@openora/core/testing';
import { bootSlots, TESTING_ENTRIES, type TestApp } from '../index.js';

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
const slots = bootSlots();

function placement(remote: readonly RemoteDomain[], strand: readonly string[] = []) {
  return servicesByHome([...TESTING_ENTRIES, ...plugins, WALLET_DEPENDENT], {
    services: SERVICES,
    homeOf: (id): ServiceName =>
      strand.includes(id) ? 'platform' : MONEY_HOME.includes(id) ? 'money' : 'platform',
    remote,
  });
}

function boot(
  name: ServiceName | null,
  env: Record<string, string | undefined>,
  remote: readonly RemoteDomain[] = [],
  strand: readonly string[] = [],
) {
  return slots.boot(
    {
      SERVICE_NAME: name ?? undefined,
      REALTIME_NAMESPACE: 'remote-domain-matrix-e2e',
      INTERNAL_API_SECRETS: 's'.repeat(32),
      CHAT_SERVICE_URL: undefined,
      MONEY_SERVICE_URL: undefined,
      ...env,
    },
    {
      plugins: [...plugins, WALLET_DEPENDENT],
      ...(name ? { service: placement(remote, strand).select(name) } : {}),
    },
  );
}

const status = async (app: TestApp, path: string) => (await app.app.request(path)).status;

beforeAll(async () => {
  plugins = await loadExtensions();
}, 120_000);

afterEach(() => slots.closeAll());

describe('a money domain reached remotely', () => {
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
      /Service "platform" is home to testing-wallet-dependent, which depends on the money modules it reaches remotely\. Place each as a module on the home service of the domain it depends on\./,
    );
  }, 120_000);
});
