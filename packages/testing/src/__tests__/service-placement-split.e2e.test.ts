import { sql } from 'drizzle-orm';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  createApp,
  defineServices,
  DRIZZLE,
  loadExtensions,
  type ExtensionEntry,
  type PluginEntry,
} from '@openora/core/server';
import { auditLog } from '@openora/core/audit/schema';
import { user, session, account, verification, twoFactor } from '@openora/core/pam/schema/identity';
import {
  bootTestApp,
  flushAudit,
  registerPlayer,
  setupTestDb,
  TESTING_ENTRIES,
  uniqueUsername,
  type TestApp,
  type TestDb,
} from '../index.js';

const SECRET = 'service-placement-split-secret-0123456789abcdef';
const SERVICES = ['money', 'platform', 'chat'] as const;
type ServiceName = (typeof SERVICES)[number];

const MONEY_HOME = [
  'wallet',
  'gaming',
  'betting',
  'bonus',
  'lobby',
  'gamification',
  'exchange-rate',
];
const SHARED_DB_PLACEMENT = {
  chat: 'platform',
  'chat-commands': 'platform',
  social: 'platform',
  'support-chat': 'platform',
  'chat-remote': 'chat',
  'money-remote': 'chat',
} as const;
const CHAT_HOME = ['chat', 'chat-commands', 'social', 'support-chat'];

let plugins: PluginEntry[];
const opened: { app?: TestApp; db?: TestDb }[] = [];

function threeServices(
  overrides: Partial<Record<string, ServiceName>> = {},
  list: readonly PluginEntry[] = plugins,
) {
  const entries: readonly ExtensionEntry[] = [...TESTING_ENTRIES, ...list];
  const homeOf = (id: string): ServiceName =>
    overrides[id] ??
    (MONEY_HOME.includes(id) ? 'money' : CHAT_HOME.includes(id) ? 'chat' : 'platform');
  return defineServices(entries, {
    services: SERVICES,
    placement: Object.fromEntries<ServiceName>(
      entries.filter((e) => e.kind !== 'infra').map((e) => [e.id, homeOf(e.id)]),
    ),
  });
}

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

const serviceEnv = (name: string, extra: Record<string, string | undefined> = {}) => ({
  SERVICE_NAME: name,
  REALTIME_NAMESPACE: 'service-placement-split-e2e',
  INTERNAL_API_SECRETS: SECRET,
  MONEY_SERVICE_URL: undefined,
  CHAT_SERVICE_URL: undefined,
  IDENTITY_SERVICE_URL: undefined,
  JOB_WORKERS: undefined,
  ...extra,
});

async function bootService(
  name: ServiceName,
  extra: Record<string, string | undefined> = {},
  config: {
    sharedRedisUrl?: string;
    db?: TestDb;
    services?: ReturnType<typeof threeServices>;
  } = {},
): Promise<TestApp> {
  const slot: { app?: TestApp; db?: TestDb } = {};
  opened.push(slot);
  const db = config.db ?? (await setupTestDb());
  slot.db = db;
  slot.app = await withEnv(serviceEnv(name, extra), () =>
    bootTestApp({
      plugins,
      service: (config.services ?? threeServices()).select(name),
      databaseUrl: db.url,
      ...(config.sharedRedisUrl ? { sharedRedisUrl: config.sharedRedisUrl } : {}),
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
  for (const db of new Set(slots.map(({ db }) => db))) {
    await db?.dispose();
  }
});

describe('a three-service split of the shipped modules', () => {
  it('serves the home routes of the money service only', async () => {
    const money = await bootService('money');
    expect(await status(money, '/wallet/balance')).toBe(401);
    expect(await status(money, '/chat/rooms')).toBe(404);
    expect(await status(money, '/promo/offers')).toBe(401);
  }, 120_000);

  it('serves the home routes of the chat service and leaves routeless money modules unserved', async () => {
    const chat = await bootService('chat');
    expect(await status(chat, '/chat/rooms')).not.toBe(404);
    expect(await status(chat, '/wallet/balance')).toBe(404);
    expect(await status(chat, '/promo/offers')).toBe(404);
  }, 120_000);

  it('boots the chat service with money-remote pulled in when MONEY_SERVICE_URL is set', async () => {
    const chat = await bootService('chat', { MONEY_SERVICE_URL: 'http://127.0.0.1:9' });
    expect(await status(chat, '/chat/rooms')).not.toBe(404);
    expect(await status(chat, '/wallet/balance')).toBe(404);
  }, 120_000);

  it('refuses the platform service that is home to chat-remote without CHAT_SERVICE_URL', async () => {
    await expect(
      bootService('platform', { MONEY_SERVICE_URL: 'http://127.0.0.1:9' }),
    ).rejects.toThrow(/home to chat-remote, but CHAT_SERVICE_URL is not set/);
  }, 120_000);

  it('refuses the platform service that is home to money-remote without MONEY_SERVICE_URL', async () => {
    await expect(
      bootService('platform', { CHAT_SERVICE_URL: 'http://127.0.0.1:9' }),
    ).rejects.toThrow(/home to money-remote, but MONEY_SERVICE_URL is not set/);
  }, 120_000);

  it('boots the platform service once both remotes have an address and drops the money and chat modules', async () => {
    const platform = await bootService('platform', {
      MONEY_SERVICE_URL: 'http://127.0.0.1:9',
      CHAT_SERVICE_URL: 'http://127.0.0.1:9',
    });
    expect(await status(platform, '/wallet/balance')).toBe(404);
    expect(await status(platform, '/chat/rooms')).toBe(404);
  }, 120_000);

  it('refuses a JOB_WORKERS queue that a routeless module registers', async () => {
    await expect(bootService('chat', { JOB_WORKERS: 'promo-bonus-expiry' })).rejects.toThrow(
      /JOB_WORKERS names queues this process does not register: promo-bonus-expiry[\s\S]*home to/,
    );
    const money = await bootService('money', { JOB_WORKERS: 'promo-bonus-expiry' });
    expect(await status(money, '/wallet/balance')).toBe(401);
  }, 120_000);
});

describe('refusals before a service boots', () => {
  it.each(['', 'wallet', 'wallet,identity:no-routes'])(
    'refuses SERVICE_MANIFEST=%j with a service selected',
    async (manifest) => {
      await expect(bootService('money', { SERVICE_MANIFEST: manifest })).rejects.toThrow(
        /SERVICE_MANIFEST is no longer read/,
      );
    },
    120_000,
  );

  it('refuses SERVICE_MANIFEST="" in a process with no service instead of booting a monolith', async () => {
    const db = await setupTestDb();
    opened.push({ db });
    await expect(
      withEnv({ SERVICE_MANIFEST: '' }, () => bootTestApp({ plugins, databaseUrl: db.url })),
    ).rejects.toThrow(/SERVICE_MANIFEST is no longer read/);
  }, 120_000);

  it('refuses chat with IDENTITY_SERVICE_URL in a monolith', async () => {
    const db = await setupTestDb();
    opened.push({ db });
    await expect(
      withEnv({ IDENTITY_SERVICE_URL: 'http://127.0.0.1:9', INTERNAL_API_SECRETS: SECRET }, () =>
        bootTestApp({ plugins, databaseUrl: db.url }),
      ),
    ).rejects.toThrow(/serves the identity module itself/);
  }, 120_000);

  it('refuses chat with IDENTITY_SERVICE_URL in a service that is home to identity', async () => {
    const services = threeServices({ identity: 'chat' });
    await expect(
      bootService('chat', { IDENTITY_SERVICE_URL: 'http://127.0.0.1:9' }, { services }),
    ).rejects.toThrow(/serves the identity module itself/);
  }, 120_000);

  it.each([
    ['without a service', undefined, /EVENT_BUS_START_ID=0 needs a selected service/],
    ['with a service', 'platform' as const, undefined],
  ])(
    'applies EVENT_BUS_START_ID=0 %s',
    async (_label, selected, refusal) => {
      const db = await setupTestDb();
      const probe = await bootTestApp({ plugins, databaseUrl: db.url });
      opened.push({ db, app: probe });
      const boot = () =>
        withEnv(
          {
            REDIS_URL: probe.redisUrl,
            EVENT_BUS_START_ID: '0',
            ...(selected
              ? serviceEnv(selected, {
                  CHAT_SERVICE_URL: 'http://127.0.0.1:9',
                  MONEY_SERVICE_URL: 'http://127.0.0.1:9',
                })
              : {}),
          },
          () =>
            createApp({
              plugins: [...TESTING_ENTRIES, ...plugins],
              ...(selected ? { service: threeServices().select(selected) } : {}),
              databaseUrl: db.url,
              cors: false,
              authSchema: { user, session, account, verification, twoFactor },
            }),
        );
      if (refusal) {
        await expect(boot()).rejects.toThrow(refusal);
        return;
      }
      const created = await boot();
      await created.close();
    },
    120_000,
  );
});

describe('two services sharing one database and redis', () => {
  it('writes each audit row once while the money service loads audit routeless', async () => {
    const db = await setupTestDb();
    opened.push({ db });
    const platform = await bootService(
      'platform',
      {
        MONEY_SERVICE_URL: undefined,
        CHAT_SERVICE_URL: undefined,
      },
      { db, services: threeServices(SHARED_DB_PLACEMENT) },
    );
    const money = await bootService(
      'money',
      {},
      {
        db,
        sharedRedisUrl: platform.redisUrl,
        services: threeServices(SHARED_DB_PLACEMENT),
      },
    );
    const email = `split-${uniqueUsername('audit')}@e2e.test`;
    const userId = await registerPlayer(platform, { email });
    await flushAudit(platform);
    await flushAudit(money);
    const rows = await platform.container
      .get(DRIZZLE)
      .db.select({ eventId: auditLog.eventId, action: auditLog.action })
      .from(auditLog)
      .where(sql`${auditLog.resourceId} = ${userId} or ${auditLog.after}->>'userId' = ${userId}`);
    expect(rows.length).toBeGreaterThan(0);
    const keys = rows.map((row) => `${row.eventId}:${row.action}`);
    expect(new Set(keys).size).toBe(keys.length);
  }, 180_000);
});
