import { randomUUID } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DRIZZLE, loadExtensions } from '@openora/core/server';
import { session } from '@openora/core/pam/schema/identity';
import { player } from '@openora/core/pam/schema/profile';
import {
  bootE2e,
  bootTestApp,
  closeE2e,
  registerPlayer,
  uniqueUsername,
  type E2e,
  type TestApp,
} from '../index.js';

const PASSWORD = 'password1234';
const MONEY_PROCESS_ENV = {
  SERVICE_MANIFEST:
    'identity:no-routes,audit,iam,compliance,exchange-rate,wallet,player-management:no-routes,mail:no-routes,tag:no-routes,chat:no-routes,gaming:no-routes',
  SERVICE_NAME: 'money',
  REALTIME_NAMESPACE: 'session-routeless-e2e',
} as const;
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

type SessionRow = typeof session.$inferSelect;

let platform: E2e;
let money: TestApp;
let moneyRole: string;
let owner: Pool;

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
  await owner.query(`REVOKE INSERT, UPDATE, DELETE ON "session" FROM "${role}"`);
  moneyRole = role;
  const url = new URL(platform.db.url);
  url.username = role;
  url.password = password;
  return url.toString();
}

beforeAll(async () => {
  platform = await bootE2e();
  owner = new Pool({ connectionString: platform.db.url });
  const moneyUrl = await createMoneyLogin();
  money = await withEnv(MONEY_PROCESS_ENV, async () =>
    bootTestApp({
      plugins: await loadExtensions(),
      databaseUrl: moneyUrl,
      sharedRedisUrl: platform.app.redisUrl,
    }),
  );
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

const platformDb = () => platform.app.container.get(DRIZZLE).db;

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

async function newSignedInPlayer() {
  const email = `routeless-${randomUUID()}@e2e.test`;
  const userId = await registerPlayer(platform.app, { email, username: uniqueUsername('rl') });
  const cookie = await signIn(email);
  expect((await fromPlatform(cookie, '/profile')).status).toBe(200);
  return { email, userId, cookie };
}

async function latestSession(userId: string): Promise<SessionRow> {
  const [row] = await platformDb()
    .select()
    .from(session)
    .where(eq(session.userId, userId))
    .orderBy(desc(session.createdAt))
    .limit(1);
  if (!row) {
    throw new Error('no session row');
  }
  return row;
}

const sessionRow = async (id: string): Promise<SessionRow | undefined> =>
  (await platformDb().select().from(session).where(eq(session.id, id)).limit(1))[0];

const fromMoney = (cookie: string) =>
  money.app.request('/wallet/balances', { headers: { cookie } });
function fromPlatform(cookie: string, path = '/wallet/balances') {
  return platform.app.app.request(path, { headers: { cookie } });
}

const playerSeenAt = async (userId: string): Promise<Date | null | undefined> =>
  (
    await platformDb()
      .select({ lastSeenAt: player.lastSeenAt })
      .from(player)
      .where(eq(player.userId, userId))
      .limit(1)
  )[0]?.lastSeenAt;

describe('a process whose identity module serves no routes never writes the session table', () => {
  it('serves a live session without refreshing or touching it, leaving presence to the platform', async () => {
    const { userId, cookie } = await newSignedInPlayer();
    const { id } = await latestSession(userId);
    const fiveMinutesAgo = new Date(Date.now() - 5 * MINUTE_MS);
    await platformDb()
      .update(session)
      .set({ expiresAt: new Date(Date.now() + 10 * DAY_MS), lastSeenAt: fiveMinutesAgo })
      .where(eq(session.id, id));
    await platformDb()
      .update(player)
      .set({ lastSeenAt: fiveMinutesAgo })
      .where(eq(player.userId, userId));
    const before = await sessionRow(id);

    expect((await fromMoney(cookie)).status).toBe(200);
    expect(await sessionRow(id)).toEqual(before);
    expect(await playerSeenAt(userId)).toEqual(fiveMinutesAgo);

    expect((await fromPlatform(cookie)).status).toBe(200);
    expect((await sessionRow(id))?.lastSeenAt?.getTime()).toBeGreaterThan(fiveMinutesAgo.getTime());
    expect((await playerSeenAt(userId))?.getTime()).toBeGreaterThan(fiveMinutesAgo.getTime());
  });

  it('refuses an expired session and leaves its row for the platform to clean up', async () => {
    const { userId, cookie } = await newSignedInPlayer();
    const { id } = await latestSession(userId);
    await platformDb()
      .update(session)
      .set({ expiresAt: new Date(Date.now() - MINUTE_MS) })
      .where(eq(session.id, id));
    const before = await sessionRow(id);

    expect((await fromMoney(cookie)).status).toBe(401);
    expect(await sessionRow(id)).toEqual(before);

    expect((await fromPlatform(cookie)).status).toBe(401);
    expect(await sessionRow(id)).toBeUndefined();
  });

  it('refuses a session the player revoked from another device', async () => {
    const { email, userId, cookie } = await newSignedInPlayer();
    const { id: revokedId } = await latestSession(userId);
    const otherDevice = await signIn(email);
    const revoke = await platform.app.app.request('/identity/sessions/me/revoke', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: otherDevice },
      body: JSON.stringify({ id: revokedId }),
    });
    expect(revoke.status).toBe(200);
    const before = await sessionRow(revokedId);

    expect((await fromMoney(cookie)).status).toBe(401);
    expect(await sessionRow(revokedId)).toEqual(before);
    expect((await fromMoney(otherDevice)).status).toBe(200);
  });

  it('refuses an idle-timed-out session without expiring it, and the platform expires it on its next touch', async () => {
    const { userId, cookie } = await newSignedInPlayer();
    const { id } = await latestSession(userId);
    await platformDb()
      .update(session)
      .set({ lastSeenAt: new Date(Date.now() - 8 * DAY_MS) })
      .where(eq(session.id, id));
    const before = await sessionRow(id);

    expect((await fromMoney(cookie)).status).toBe(401);
    expect(await sessionRow(id)).toEqual(before);

    expect((await fromPlatform(cookie)).status).toBe(401);
    const expired = await platformDb()
      .select({ expiresAt: session.expiresAt })
      .from(session)
      .where(and(eq(session.id, id)));
    expect(expired[0]?.expiresAt.getTime()).toBeLessThanOrEqual(Date.now());
  });
});
