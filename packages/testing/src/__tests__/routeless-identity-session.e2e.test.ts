import { randomUUID } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MONEY_MODULE_IDS } from '@openora/core/contracts';
import { DRIZZLE, EVENT_BUS, loadExtensions } from '@openora/core/server';
import { session } from '@openora/core/pam/schema/identity';
import { player } from '@openora/core/pam/schema/profile';
import {
  bootE2e,
  bootTestApp,
  closeE2e,
  splitService,
  registerPlayer,
  uniqueUsername,
  type E2e,
  type TestApp,
} from '../index.js';

const PASSWORD = 'password1234';
const MONEY_HOME = ['audit', 'iam', 'compliance', ...MONEY_MODULE_IDS];
const MONEY_PROCESS_ENV = {
  SERVICE_NAME: 'money',
  REALTIME_NAMESPACE: 'session-routeless-e2e',
} as const;
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const SEEN_TOPIC = 'identity.session.seen';
const POLL_MS = 100;
const POLL_TIMEOUT_MS = 30_000;

type SessionRow = typeof session.$inferSelect;

let platform: E2e;
let money: TestApp;
let moneyRole: string;
let owner: Pool;
let moneyLogin: Pool;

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
  const probe = new Pool({ connectionString: loginUrl(role, password) });
  try {
    await expect(probe.query('update session set last_seen_at = now()')).rejects.toThrow(
      /permission denied/,
    );
  } finally {
    await probe.end();
  }
  moneyRole = role;
  return loginUrl(role, password);
}

function loginUrl(role: string, password: string): string {
  const url = new URL(platform.db.url);
  url.username = role;
  url.password = password;
  return url.toString();
}

beforeAll(async () => {
  platform = await bootE2e();
  owner = new Pool({ connectionString: platform.db.url });
  const moneyUrl = await createMoneyLogin();
  moneyLogin = new Pool({ connectionString: moneyUrl });
  money = await withEnv(MONEY_PROCESS_ENV, async () => {
    const plugins = await loadExtensions();
    return bootTestApp({
      plugins,
      service: splitService('money', MONEY_HOME, plugins),
      databaseUrl: moneyUrl,
      sharedRedisUrl: platform.app.redisUrl,
    });
  });
}, 180_000);

afterAll(async () => {
  await money?.close();
  await moneyLogin?.end();
  if (owner && moneyRole) {
    await owner.query(`DROP OWNED BY "${moneyRole}"`);
    await owner.query(`DROP ROLE "${moneyRole}"`);
  }
  await owner?.end();
  await closeE2e(platform);
});

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function eventually(reached: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (!(await reached())) {
    if (Date.now() >= deadline) {
      throw new Error(`condition not met within ${POLL_TIMEOUT_MS}ms`);
    }
    await delay(POLL_MS);
  }
}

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

const withoutPresence = (row: SessionRow | undefined) =>
  row ? { ...row, lastSeenAt: null, updatedAt: null } : undefined;

const seenEvents = async (sessionId: string): Promise<number> =>
  (
    await owner.query<{ total: number }>(
      "select count(*)::int as total from event_outbox where topic = $1 and payload->>'sessionId' = $2",
      [SEEN_TOPIC, sessionId],
    )
  ).rows[0]?.total ?? 0;

const playerSeenAt = async (userId: string): Promise<Date | null | undefined> =>
  (
    await platformDb()
      .select({ lastSeenAt: player.lastSeenAt })
      .from(player)
      .where(eq(player.userId, userId))
      .limit(1)
  )[0]?.lastSeenAt;

describe('a process whose identity module serves no routes never writes the session table', () => {
  it('serves a live session without refreshing it, and the owner stamps the presence it forwards', async () => {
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
    expect(await seenEvents(id)).toBe(1);

    await eventually(
      async () =>
        ((await sessionRow(id))?.lastSeenAt?.getTime() ?? 0) > fiveMinutesAgo.getTime() &&
        ((await playerSeenAt(userId))?.getTime() ?? 0) > fiveMinutesAgo.getTime(),
    );
    const after = await sessionRow(id);
    expect(withoutPresence(after)).toEqual(withoutPresence(before));
    expect(after?.updatedAt.getTime()).toBeGreaterThan(before?.updatedAt.getTime() ?? 0);
  });

  it('forwards no further presence while the stamp is fresh', async () => {
    const { userId, cookie } = await newSignedInPlayer();
    const { id } = await latestSession(userId);
    const fiveMinutesAgo = new Date(Date.now() - 5 * MINUTE_MS);
    await platformDb()
      .update(session)
      .set({ lastSeenAt: fiveMinutesAgo })
      .where(eq(session.id, id));

    expect((await fromMoney(cookie)).status).toBe(200);
    await eventually(
      async () => ((await sessionRow(id))?.lastSeenAt?.getTime() ?? 0) > fiveMinutesAgo.getTime(),
    );
    const stamped = await sessionRow(id);

    expect((await fromMoney(cookie)).status).toBe(200);
    expect((await fromMoney(cookie)).status).toBe(200);

    expect(await seenEvents(id)).toBe(1);
    expect(await sessionRow(id)).toEqual(stamped);
  });

  it('forwards presence once per window while the owner stamps nothing', async () => {
    const { userId, cookie } = await newSignedInPlayer();
    const { id } = await latestSession(userId);
    const fiveMinutesAgo = new Date(Date.now() - 5 * MINUTE_MS);
    await platformDb()
      .update(session)
      .set({ lastSeenAt: fiveMinutesAgo })
      .where(eq(session.id, id));

    expect((await fromMoney(cookie)).status).toBe(200);
    await eventually(
      async () => ((await sessionRow(id))?.lastSeenAt?.getTime() ?? 0) > fiveMinutesAgo.getTime(),
    );
    await platformDb()
      .update(session)
      .set({ lastSeenAt: fiveMinutesAgo })
      .where(eq(session.id, id));

    for (let request = 0; request < 3; request += 1) {
      expect((await fromMoney(cookie)).status).toBe(200);
    }
    expect((await sessionRow(id))?.lastSeenAt?.getTime()).toBe(fiveMinutesAgo.getTime());
    expect(await seenEvents(id)).toBe(1);
  });

  it('forwards presence once for requests that arrive together', async () => {
    const { userId, cookie } = await newSignedInPlayer();
    const { id } = await latestSession(userId);
    await platformDb()
      .update(session)
      .set({ lastSeenAt: new Date(Date.now() - 5 * MINUTE_MS) })
      .where(eq(session.id, id));

    const responses = await Promise.all([fromMoney(cookie), fromMoney(cookie), fromMoney(cookie)]);

    expect(responses.map((res) => res.status)).toEqual([200, 200, 200]);
    expect(await seenEvents(id)).toBe(1);
  });

  it('never lets a forwarded stamp put the session ahead of the owner clock', async () => {
    const { userId } = await newSignedInPlayer();
    const { id } = await latestSession(userId);
    const hourAgo = new Date(Date.now() - 60 * MINUTE_MS);
    await platformDb().update(session).set({ lastSeenAt: hourAgo }).where(eq(session.id, id));

    await platformDb().transaction((tx) =>
      platform.app.container.get(EVENT_BUS).emitInTransaction(tx, SEEN_TOPIC, {
        userId,
        sessionId: id,
        seenAt: new Date(Date.now() + DAY_MS).toISOString(),
      }),
    );
    await eventually(
      async () => ((await sessionRow(id))?.lastSeenAt?.getTime() ?? 0) > hourAgo.getTime(),
    );

    const stamped = (await sessionRow(id))?.lastSeenAt?.getTime() ?? 0;
    expect(stamped).toBeGreaterThan(hourAgo.getTime());
    expect(stamped).toBeLessThanOrEqual(Date.now());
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
