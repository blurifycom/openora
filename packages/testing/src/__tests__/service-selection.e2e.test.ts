import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadExtensions, type PluginEntry } from '@openora/core/server';
import { bootTestApp, setupTestDb, splitService, type TestApp, type TestDb } from '../index.js';

const GEO_IP: PluginEntry = {
  id: 'testing-geo-ip',
  path: fileURLToPath(new URL('../test-geo-ip-plugin.ts', import.meta.url)),
};
const SPLIT_ENV = { SERVICE_NAME: 'money', REALTIME_NAMESPACE: 'service-selection-e2e' };

let db: TestDb;
let plugins: PluginEntry[];

async function withEnv<T>(
  vars: Record<string, string | undefined>,
  run: () => Promise<T>,
): Promise<T> {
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
  env: Record<string, string | undefined>,
  config: Partial<Parameters<typeof bootTestApp>[0]>,
): Promise<TestApp> {
  return withEnv(env, () => bootTestApp({ plugins, databaseUrl: db.url, ...config }));
}

beforeAll(async () => {
  db = await setupTestDb();
  plugins = await loadExtensions();
}, 120_000);

afterAll(async () => {
  await db?.dispose();
});

describe('createApp service selection', () => {
  it('refuses SERVICE_MANIFEST even without a selected service', async () => {
    await expect(boot({ SERVICE_MANIFEST: 'wallet' }, {})).rejects.toThrow(
      /SERVICE_MANIFEST[\s\S]*defineServices/,
    );
  });

  it.each(['SERVICE_NAME', 'REALTIME_NAMESPACE'])(
    'refuses a selected service without %s',
    async (unset) => {
      await expect(
        boot(
          { ...SPLIT_ENV, [unset]: undefined },
          { service: splitService('money', ['wallet'], plugins) },
        ),
      ).rejects.toThrow(new RegExp(`Service "money" is selected but ${unset}`));
    },
  );

  it('refuses a plugin list with a module no service is home to', async () => {
    await expect(
      boot(SPLIT_ENV, {
        plugins: [...plugins, GEO_IP],
        service: splitService('money', ['wallet'], plugins),
      }),
    ).rejects.toThrow(/no service is home to: testing-geo-ip/);
  });

  it('boots a placed module missing from the plugin list and serves only its home routes', async () => {
    const app = await boot(SPLIT_ENV, {
      service: splitService('money', ['wallet'], [...plugins, GEO_IP]),
    });
    try {
      expect((await app.app.request('/wallet/balance')).status).toBe(401);
      expect((await app.app.request('/chat/rooms')).status).toBe(404);
    } finally {
      await app.close();
    }
  }, 120_000);
});
