import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadExtensions, type PluginEntry } from '@openora/core/server';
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
  'testing-withdrawal-screener',
  'testing-failing-withdrawal-screener',
];
const SCREENER: PluginEntry = {
  id: 'testing-withdrawal-screener',
  path: fileURLToPath(new URL('../test-withdrawal-screener-plugin.ts', import.meta.url)),
};
const FAILING_SCREENER: PluginEntry = {
  id: 'testing-failing-withdrawal-screener',
  path: fileURLToPath(new URL('../test-failing-withdrawal-screener-plugin.ts', import.meta.url)),
};
const REMOTE_MONEY_URL = 'http://127.0.0.1:9';

let plugins: PluginEntry[];
const slots = bootSlots();

const env = (name: ServiceName | undefined, moneyUrl: string | undefined) => ({
  SERVICE_NAME: name,
  REALTIME_NAMESPACE: 'dropped-control-binder-e2e',
  INTERNAL_API_SECRETS: 's'.repeat(32),
  CHAT_SERVICE_URL: undefined,
  MONEY_SERVICE_URL: moneyUrl,
});

function bootPlatform(screener: PluginEntry = SCREENER): Promise<TestApp> {
  const services = servicesByHome([...TESTING_ENTRIES, ...plugins, screener], {
    services: SERVICES,
    homeOf: (id): ServiceName => (MONEY_HOME.includes(id) ? 'money' : 'platform'),
    remote: ['money'],
  });
  return slots.boot(env('platform', REMOTE_MONEY_URL), {
    plugins: [...plugins, screener],
    service: services.select('platform'),
  });
}

beforeAll(async () => {
  plugins = await loadExtensions();
}, 120_000);

afterEach(() => slots.closeAll());

describe('a withdrawal screener overlay that depends on a remotely reached domain', () => {
  it('refuses a service whose tag module loses the screener, naming binder and domain', async () => {
    await expect(bootPlatform()).rejects.toThrow(
      /tag runs without WITHDRAWAL_SCREENER \(bound by testing-withdrawal-screener, which is not loaded because it depends on the money modules this service reaches remotely\)/,
    );
  }, 120_000);

  it('refuses the boot, naming the overlay, when the dropped binder also fails to register', async () => {
    await expect(bootPlatform(FAILING_SCREENER)).rejects.toThrow(
      /tag runs without WITHDRAWAL_SCREENER[\s\S]*testing-failing-withdrawal-screener/,
    );
  }, 120_000);

  it('boots a monolith with the same overlay and no money URL', async () => {
    const app = await slots.boot(env(undefined, undefined), { plugins: [...plugins, SCREENER] });
    expect((await app.app.request('/wallet/balance')).status).toBe(401);
  }, 120_000);
});
