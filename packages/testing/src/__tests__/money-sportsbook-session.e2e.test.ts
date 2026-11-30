import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { JOB_QUEUE, SPORTSBOOK_LEDGER, queue } from '@openora/core/contracts';
import { loadExtensions } from '@openora/core/server';
import {
  asAdmin,
  bootE2e,
  bootTestApp,
  closeE2e,
  registerAndMaterializePlayer,
  uniqueUsername,
  type E2e,
  type TestApp,
} from '../index.js';
import { mockSportsbookProviderState } from '../test-sportsbook-provider-plugin.js';

const PLAYER_IP = '203.0.113.20';
const STALE_AFTER_SECONDS = 60;
const POLL_TIMEOUT_MS = 20_000;
const SPORTSBOOK_RECONCILE = queue('sportsbook.reconcile');
const PASSWORD = 'password1234';
type MoneyCaller = (path: string, init: RequestInit) => Promise<Response>;
const MONEY_PROCESS_ENV = {
  SERVICE_MANIFEST: [
    'wallet',
    'betting',
    'identity:no-routes',
    'compliance:no-routes',
    'audit:no-routes',
    'iam:no-routes',
    'exchange-rate:no-routes',
    'player-management:no-routes',
    'mail:no-routes',
    'tag:no-routes',
    'chat:no-routes',
    'gaming:no-routes',
    'testing-geo-ip',
    'testing-exchange-rate-provider',
    'testing-sportsbook-provider',
  ].join(','),
  SERVICE_NAME: 'money',
  REALTIME_NAMESPACE: 'money-sportsbook-e2e',
  MONEY_PORTS_CALLERS: 'platform',
  LEDGER_PROJECTION_STALE_MS: String(STALE_AFTER_SECONDS * 1000),
} as const;

const testPlugins = [
  'test-geo-ip-plugin.ts',
  'test-exchange-rate-provider-plugin.ts',
  'test-sportsbook-provider-plugin.ts',
].map((file) => ({
  id: `testing-${file.replace(/^test-/, '').replace(/-plugin\.ts$/, '')}`,
  path: fileURLToPath(new URL(`../${file}`, import.meta.url)),
}));

let platform: E2e;
let money: TestApp;
let owner: Pool;
let moneyRole: string;

async function withEnv<T>(vars: Record<string, string>, run: () => Promise<T>): Promise<T> {
  const previous = Object.fromEntries(Object.keys(vars).map((key) => [key, process.env[key]]));
  Object.assign(process.env, vars);
  try {
    return await run();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

function loginUrl(role: string, password: string): string {
  const url = new URL(platform.db.url);
  url.username = role;
  url.password = password;
  return url.toString();
}

async function createMoneyLogin(): Promise<string> {
  const role = `money_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const password = randomUUID();
  await owner.query(`CREATE ROLE "${role}" LOGIN PASSWORD '${password}'`);
  await owner.query(
    `GRANT CONNECT ON DATABASE "${new URL(platform.db.url).pathname.slice(1)}" TO "${role}"`,
  );
  await owner.query(`GRANT USAGE ON SCHEMA public TO "${role}"`);
  await owner.query(
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${role}"`,
  );
  await owner.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO "${role}"`);
  await owner.query(`REVOKE INSERT, UPDATE, DELETE ON "player" FROM "${role}"`);
  moneyRole = role;
  return loginUrl(role, password);
}

async function enableSportsbook(): Promise<void> {
  const admin = await asAdmin(platform.app.app);
  const res = await admin.put('/backoffice/sportsbook/config', {
    enabled: true,
    currencies: [{ currency: 'USD', decimals: 2 }],
    blockedCountries: [],
    reserveTimeoutSeconds: 30,
    settlementGraceMinutes: 10,
    sessionTtlMinutes: 60,
  });
  expect(res.status).toBe(200);
}

async function signIn(email: string): Promise<string> {
  const res = await platform.app.app.request('/identity/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  expect(res.status).toBe(200);
  const cookie = res.headers.get('set-cookie')?.split(';')[0];
  if (!cookie) {
    throw new Error('login set no session cookie');
  }
  return cookie;
}

async function signedInOnMoney(email: string): Promise<MoneyCaller> {
  const cookie = await signIn(email);
  return async (path, init) => {
    const headers = new Headers(init.headers);
    headers.set('cookie', cookie);
    return money.app.request(path, { ...init, headers });
  };
}

async function newPlayer(): Promise<{ email: string; userId: string }> {
  const email = `money-sportsbook-${randomUUID()}@e2e.test`;
  const { userId } = await registerAndMaterializePlayer(platform.app, {
    email,
    username: uniqueUsername('msb'),
  });
  return { email, userId };
}

const openSession = (onMoney: MoneyCaller) =>
  onMoney('/sportsbook/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': PLAYER_IP },
    body: JSON.stringify({ currency: 'USD' }),
  });

const beatAgo = (seconds: number) =>
  owner.query(
    `insert into ledger_projection_heartbeat (projection, beat_at)
     values ('play_eligibility', now() - make_interval(secs => $1))
     on conflict (projection) do update set beat_at = excluded.beat_at`,
    [seconds],
  );

const liveSessionOf = async (userId: string): Promise<string> => {
  const { rows } = await owner.query<{ id: string }>(
    'select id from sportsbook_session where user_id = $1 and revoked_at is null',
    [userId],
  );
  const [row] = rows;
  if (!row) {
    throw new Error(`no live sportsbook session for ${userId}`);
  }
  return row.id;
};

async function waitUntil(check: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (!(await check())) {
    if (Date.now() >= deadline) {
      throw new Error(`condition not met within ${POLL_TIMEOUT_MS}ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function playerWithSession(): Promise<{ email: string; userId: string; sessionId: string }> {
  const player = await newPlayer();
  const res = await openSession(await signedInOnMoney(player.email));
  expect(res.status).toBe(200);
  return { ...player, sessionId: await liveSessionOf(player.userId) };
}

const liveSessionCount = async (userId: string): Promise<number> =>
  (
    await owner.query<{ total: number }>(
      'select count(*)::int as total from sportsbook_session where user_id = $1 and revoked_at is null',
      [userId],
    )
  ).rows[0]?.total ?? 0;

const sessionsOf = async (userId: string): Promise<number> =>
  (
    await owner.query<{ total: number }>(
      'select count(*)::int as total from sportsbook_session where user_id = $1',
      [userId],
    )
  ).rows[0]?.total ?? 0;

beforeAll(async () => {
  platform = await withEnv({ JOB_WORKERS: '!sportsbook.*' }, async () =>
    bootE2e({ plugins: [...(await loadExtensions()), ...testPlugins] }),
  );
  owner = new Pool({ connectionString: platform.db.url });
  const moneyUrl = await createMoneyLogin();
  money = await withEnv(MONEY_PROCESS_ENV, async () =>
    bootTestApp({
      plugins: [...(await loadExtensions()), ...testPlugins],
      databaseUrl: moneyUrl,
      sharedRedisUrl: platform.app.redisUrl,
    }),
  );
  await enableSportsbook();
}, 180_000);

afterAll(async () => {
  await money?.close();
  if (owner && moneyRole) {
    await owner.query(`DROP OWNED BY "${moneyRole}"`);
    await owner.query(`DROP ROLE "${moneyRole}"`);
  }
  await owner?.end();
  await closeE2e(platform);
});

describe('a money process that may only read the player profile table', () => {
  beforeEach(() => beatAgo(1));

  it('opens a sportsbook session for an eligible player', async () => {
    mockSportsbookProviderState.reset();
    const { email, userId } = await newPlayer();

    const res = await openSession(await signedInOnMoney(email));

    expect(res.status).toBe(200);
    expect(await sessionsOf(userId)).toBe(1);
    expect(mockSportsbookProviderState.issued).toEqual([
      expect.objectContaining({ userId, currency: 'USD' }),
    ]);
  });

  it('refuses a session to a player the ledger holds no play eligibility for', async () => {
    mockSportsbookProviderState.reset();
    const { email, userId } = await newPlayer();
    const onMoney = await signedInOnMoney(email);
    await owner.query('delete from ledger_play_eligibility where user_id = $1', [userId]);

    const res = await openSession(onMoney);

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ data: { reason: 'account_inactive' } });
    expect(await sessionsOf(userId)).toBe(0);
    expect(mockSportsbookProviderState.issued).toEqual([]);
  });

  it('answers 503 and opens no session while the play eligibility projection is stale', async () => {
    mockSportsbookProviderState.reset();
    const { email, userId } = await newPlayer();
    const onMoney = await signedInOnMoney(email);
    await beatAgo(STALE_AFTER_SECONDS * 10);

    const res = await openSession(onMoney);

    expect(res.status).toBe(503);
    expect(await sessionsOf(userId)).toBe(0);
    expect(mockSportsbookProviderState.issued).toEqual([]);
  });

  it('refuses the provider session lookup while the projection is stale', async () => {
    const { sessionId } = await playerWithSession();
    await beatAgo(STALE_AFTER_SECONDS * 10);

    const outcome = await money.container
      .get(SPORTSBOOK_LEDGER)
      .session({ provider: 'test-provider', sessionId });

    expect(outcome).toEqual({ status: 'refused', reason: 'session_invalid' });
  });

  it('still revokes a blocked player in the ineligible sweep while the projection is stale', async () => {
    const eligible = await playerWithSession();
    const blocked = await playerWithSession();
    await owner.query('update ledger_play_eligibility set rg_blocked = true where user_id = $1', [
      blocked.userId,
    ]);
    await beatAgo(STALE_AFTER_SECONDS * 10);

    await money.container.get(JOB_QUEUE).enqueue(SPORTSBOOK_RECONCILE, {});

    await waitUntil(async () => (await liveSessionCount(blocked.userId)) === 0);
    expect(await liveSessionCount(eligible.userId)).toBe(1);
  });
});
