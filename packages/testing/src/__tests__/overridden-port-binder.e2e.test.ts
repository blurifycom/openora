import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { MONEY_MODULE_IDS, PAYMENT_ADAPTER } from '@openora/core/contracts';
import { loadExtensions, type PluginEntry, type RemoteDomain } from '@openora/core/server';
import { servicesByHome } from '@openora/core/testing';
import { bootSlots, TESTING_ENTRIES } from '../index.js';

const SERVICES = ['money', 'api'] as const;
type ServiceName = (typeof SERVICES)[number];
const MONEY_HOME: readonly string[] = MONEY_MODULE_IDS;
const PAYMENT_OVERLAY: PluginEntry = {
  id: 'testing-payment-webhook',
  path: fileURLToPath(new URL('../test-payment-webhook-plugin.ts', import.meta.url)),
};
const REMOTE_MONEY_URL = 'http://127.0.0.1:9';

let plugins: PluginEntry[];
const slots = bootSlots();

function boot(name: ServiceName, remote: readonly RemoteDomain[], moneyUrl?: string) {
  const services = servicesByHome([...TESTING_ENTRIES, ...plugins, PAYMENT_OVERLAY], {
    services: SERVICES,
    homeOf: (id): ServiceName => (MONEY_HOME.includes(id) ? 'money' : 'api'),
    remote,
  });
  return slots.boot(
    {
      SERVICE_NAME: name,
      REALTIME_NAMESPACE: 'overridden-port-binder-e2e',
      INTERNAL_API_SECRETS: 's'.repeat(32),
      CHAT_SERVICE_URL: undefined,
      MONEY_SERVICE_URL: moneyUrl,
    },
    { plugins: [...plugins, PAYMENT_OVERLAY], service: services.select(name) },
  );
}

beforeAll(async () => {
  plugins = await loadExtensions();
}, 120_000);

afterEach(() => slots.closeAll());

describe('an overlay homed on another service that rebinds a wallet port', () => {
  it('loads on the wallet home service, so deposits use the overlay adapter as in the monolith', async () => {
    const money = await boot('money', []);
    expect(
      await money.container.get(PAYMENT_ADAPTER).issueDepositAddress?.('player-1', 'BTC'),
    ).toEqual({ address: 'addr-player-1-BTC' });
    expect((await money.app.request('/wallet/balance')).status).toBe(401);
  }, 120_000);

  it('refuses the service home to the overlay when it reaches the wallet remotely', async () => {
    await expect(boot('api', ['money'], REMOTE_MONEY_URL)).rejects.toThrow(
      /Service "api" is home to testing-payment-webhook, which depends on the money modules it reaches remotely/,
    );
  }, 120_000);
});
