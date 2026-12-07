import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MONEY_MODULE_IDS } from '@openora/core/contracts';
import { loadExtensions, type PluginEntry } from '@openora/core/server';
import { bootSlots, setupTestDb, splitService, type TestDb } from '../index.js';

const GEO_IP: PluginEntry = {
  id: 'testing-geo-ip',
  path: fileURLToPath(new URL('../test-geo-ip-plugin.ts', import.meta.url)),
};
const SPLIT_ENV = { SERVICE_NAME: 'money', REALTIME_NAMESPACE: 'service-selection-e2e' };

const slots = bootSlots();
let db: TestDb;
let plugins: PluginEntry[];

beforeAll(async () => {
  db = await setupTestDb();
  slots.track({ db });
  plugins = await loadExtensions();
}, 120_000);

afterAll(() => slots.closeAll());

describe('createApp service selection', () => {
  it('refuses SERVICE_MANIFEST even without a selected service', async () => {
    await expect(slots.boot({ SERVICE_MANIFEST: 'wallet' }, { plugins }, db)).rejects.toThrow(
      /SERVICE_MANIFEST[\s\S]*defineServices/,
    );
  });

  it.each(['SERVICE_NAME', 'REALTIME_NAMESPACE'])(
    'refuses a selected service without %s',
    async (unset) => {
      await expect(
        slots.boot(
          { ...SPLIT_ENV, [unset]: undefined },
          { plugins, service: splitService('money', MONEY_MODULE_IDS, plugins) },
          db,
        ),
      ).rejects.toThrow(new RegExp(`Service "money" is selected but ${unset}`));
    },
  );

  it('refuses a plugin list with a module no service is home to', async () => {
    await expect(
      slots.boot(
        SPLIT_ENV,
        {
          plugins: [...plugins, GEO_IP],
          service: splitService('money', MONEY_MODULE_IDS, plugins),
        },
        db,
      ),
    ).rejects.toThrow(/no service is home to: testing-geo-ip/);
  });

  it('boots a placed module missing from the plugin list and serves only its home routes', async () => {
    const app = await slots.boot(
      SPLIT_ENV,
      { plugins, service: splitService('money', MONEY_MODULE_IDS, [...plugins, GEO_IP]) },
      db,
    );
    expect((await app.app.request('/wallet/balance')).status).toBe(401);
    expect((await app.app.request('/chat/rooms')).status).toBe(404);
  }, 120_000);
});
