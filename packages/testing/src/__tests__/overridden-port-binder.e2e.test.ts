import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { MONEY_MODULE_IDS, PAYMENT_ADAPTER } from '@openora/core/contracts';
import { loadExtensions, type PluginEntry } from '@openora/core/server';
import { servicesByHome } from '@openora/core/testing';
import { bootSlots, TESTING_ENTRIES } from '../index.js';

const SERVICES = ['money', 'api'] as const;
type ServiceName = (typeof SERVICES)[number];
const MONEY_HOME: readonly string[] = MONEY_MODULE_IDS;
const PAYMENT_OVERLAY: PluginEntry = {
  id: 'testing-payment-webhook',
  path: fileURLToPath(new URL('../test-payment-webhook-plugin.ts', import.meta.url)),
};
const SHADOW_DEPENDENT: PluginEntry = {
  id: 'testing-shadow-dependent',
  path: fileURLToPath(new URL('./support/test-shadow-dependent-plugin.ts', import.meta.url)),
};
const SHADOW_PAYMENT: PluginEntry = {
  id: 'testing-shadow-payment',
  path: fileURLToPath(new URL('./support/test-shadow-payment-plugin.ts', import.meta.url)),
};

let plugins: PluginEntry[];
const slots = bootSlots();

function boot(name: ServiceName, overlays: readonly PluginEntry[], homeOnMoney: readonly string[]) {
  const services = servicesByHome([...TESTING_ENTRIES, ...plugins, ...overlays], {
    services: SERVICES,
    homeOf: (id): ServiceName =>
      MONEY_HOME.includes(id) || homeOnMoney.includes(id) ? 'money' : 'api',
    remote: [],
  });
  return slots.boot(
    {
      SERVICE_NAME: name,
      REALTIME_NAMESPACE: 'overridden-port-binder-e2e',
      INTERNAL_API_SECRETS: 's'.repeat(32),
      CHAT_SERVICE_URL: undefined,
      MONEY_SERVICE_URL: undefined,
    },
    { plugins: [...plugins, ...overlays], service: services.select(name) },
  );
}

beforeAll(async () => {
  plugins = await loadExtensions();
}, 120_000);

afterEach(() => slots.closeAll());

describe('an overlay homed on another service that rebinds a wallet port', () => {
  it('loads on the wallet home service, so deposits use the overlay adapter as in the monolith', async () => {
    const money = await boot('money', [PAYMENT_OVERLAY], []);
    expect(
      await money.container.get(PAYMENT_ADAPTER).issueDepositAddress?.('player-1', 'BTC'),
    ).toEqual({ address: 'addr-player-1-BTC' });
    expect((await money.app.request('/wallet/balance')).status).toBe(401);
  }, 120_000);

  it('resolves the binder the monolith resolves when a module homed elsewhere decides the order', async () => {
    const money = await boot(
      'money',
      [SHADOW_DEPENDENT, PAYMENT_OVERLAY, SHADOW_PAYMENT],
      [PAYMENT_OVERLAY.id, SHADOW_PAYMENT.id],
    );
    expect(
      await money.container.get(PAYMENT_ADAPTER).issueDepositAddress?.('player-1', 'BTC'),
    ).toEqual({ address: 'addr-player-1-BTC' });
  }, 120_000);
});
