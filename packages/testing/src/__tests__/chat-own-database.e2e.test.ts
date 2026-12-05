import { randomInt, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { eq, getTableName, inArray } from 'drizzle-orm';
import { Pool } from 'pg';
import { getRequestListener } from '@hono/node-server';
import * as z from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DRIZZLE,
  SESSION_RESOLVER_ROUTE,
  SessionResolverWire,
  createInternalClient,
  loadExtensions,
} from '@openora/core/server';
import { CHAT_REALTIME_TRANSPORT } from '@openora/core/contracts';
import {
  account,
  adminTrustedDevice,
  phoneVerificationSession,
  session,
  smsOtpSession,
  twoFactor,
  user,
  verification,
} from '@openora/core/pam/schema/identity';
import { player, playerAcquisition } from '@openora/core/pam/schema/profile';
import {
  bootE2e,
  bootTestApp,
  closeE2e,
  registerPlayer,
  type E2e,
  type TestApp,
} from '../index.js';

const PASSWORD = 'password1234';
const INTERNAL_API_SECRET = 'e2e-internal-api-secret-0123456789abcdef';
const CHAT_SERVICE_NAME = 'chat';
const GLOBAL_ROOM = '__global';
const GLOBAL_CHANNEL = 'chat:global';
const CHAT_MANIFEST = [
  'chat',
  'chat-commands',
  'social',
  'identity:no-routes',
  'audit:no-routes',
  'iam:no-routes',
  'mail:no-routes',
  'compliance:no-routes',
  'player-management:no-routes',
  'wallet:no-routes',
  'exchange-rate:no-routes',
  'gaming:no-routes',
  'tag:no-routes',
].join(',');

const PLATFORM_ENV = {
  INTERNAL_API_SECRETS: INTERNAL_API_SECRET,
  ACCOUNT_READER_CALLERS: CHAT_SERVICE_NAME,
  SESSION_RESOLVER_CALLERS: CHAT_SERVICE_NAME,
  ADMIN_PERMISSION_CALLERS: CHAT_SERVICE_NAME,
} as const;

const PLATFORM_TABLES = [
  user,
  session,
  account,
  verification,
  twoFactor,
  smsOtpSession,
  phoneVerificationSession,
  adminTrustedDevice,
  player,
  playerAcquisition,
].map((table) => getTableName(table));

let platform: E2e;
let platformServer: Server;
let platformPort: number;
let chat: TestApp;
let chatRole: string;
let owner: Pool;
let chatLogin: Pool;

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

async function createChatLogin(): Promise<string> {
  const role = `chat_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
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
  for (const table of PLATFORM_TABLES) {
    await owner.query(`REVOKE ALL ON "${table}" FROM "${role}"`);
  }
  chatRole = role;
  const url = loginUrl(role, password);
  const probe = new Pool({ connectionString: url });
  try {
    await expect(probe.query('select 1 from "user"')).rejects.toThrow(/permission denied/);
  } finally {
    await probe.end();
  }
  return url;
}

async function listen(
  app: TestApp,
  port = 0,
): Promise<{ server: Server; origin: string; port: number }> {
  const server = createServer(getRequestListener(app.app.fetch));
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('the platform test server has no port');
  }
  return { server, origin: `http://127.0.0.1:${address.port}`, port: address.port };
}

async function stopServer(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
}

beforeAll(async () => {
  platform = await withEnv(PLATFORM_ENV, () => bootE2e());
  const listening = await listen(platform.app);
  platformServer = listening.server;
  platformPort = listening.port;
  owner = new Pool({ connectionString: platform.db.url });
  const chatUrl = await createChatLogin();
  chatLogin = new Pool({ connectionString: chatUrl });
  chat = await withEnv(
    {
      INTERNAL_API_SECRETS: INTERNAL_API_SECRET,
      IDENTITY_SERVICE_URL: listening.origin,
      SERVICE_NAME: CHAT_SERVICE_NAME,
      REALTIME_NAMESPACE: 'chat-own-database-e2e',
      SERVICE_MANIFEST: CHAT_MANIFEST,
    },
    async () =>
      bootTestApp({
        plugins: await loadExtensions(),
        databaseUrl: chatUrl,
        sharedRedisUrl: platform.app.redisUrl,
      }),
  );
}, 180_000);

afterAll(async () => {
  await chat?.close();
  await chatLogin?.end();
  if (platformServer) {
    await stopServer(platformServer);
  }
  if (owner && chatRole) {
    await owner.query(`DROP OWNED BY "${chatRole}"`);
    await owner.query(`DROP ROLE "${chatRole}"`);
  }
  await owner?.end();
  await closeE2e(platform);
});

type NewPlayer = { userId: string; username: string; cookie: string };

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

async function newPlayer(username: string, role?: 'admin'): Promise<NewPlayer> {
  const email = `chat-own-db-${randomUUID()}@e2e.test`;
  const userId = await registerPlayer(platform.app, { email, username, password: PASSWORD });
  if (role) {
    await platform.app.container
      .get(DRIZZLE)
      .db.update(user)
      .set({ role })
      .where(eq(user.id, userId));
  }
  return { userId, username, cookie: await signIn(email) };
}

const sharedPrefix = () => `mq${randomInt(10 ** 6, 10 ** 7)}`;

const mentionSearch = (viewer: NewPlayer, q: string) =>
  chat.app.request(`/chat-command/mention-search?q=${q}&roomId=${GLOBAL_ROOM}&limit=20`, {
    headers: { cookie: viewer.cookie },
  });

const MentionsSchema = z.array(z.object({ userId: z.string(), username: z.string() }));

describe('mention search in a chat service on a database of its own', () => {
  it('lists the other players matching the query through the identity service, never the viewer', async () => {
    const prefix = sharedPrefix();
    const viewer = await newPlayer(`${prefix}_viewer`);
    const other = await newPlayer(`${prefix}_other`);

    const res = await mentionSearch(viewer, prefix);

    expect(res.status).toBe(200);
    const mentions = MentionsSchema.parse(await res.json());
    expect(mentions).toEqual([{ userId: other.userId, username: other.username }]);
  });

  it('leaves out a player the viewer has blocked', async () => {
    const prefix = sharedPrefix();
    const viewer = await newPlayer(`${prefix}_viewer`);
    const kept = await newPlayer(`${prefix}_kept`);
    const blocked = await newPlayer(`${prefix}_blocked`);

    const block = await chat.app.request('/chat/blocks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: viewer.cookie },
      body: JSON.stringify({ blockedId: blocked.userId }),
    });
    expect(block.status).toBe(200);
    const res = await mentionSearch(viewer, prefix);

    expect(res.status).toBe(200);
    const mentions = MentionsSchema.parse(await res.json());
    expect(mentions.map((mention) => mention.userId)).toEqual([kept.userId]);
  });

  it('still finds a match when the viewer has blocked more players than a search window holds', async () => {
    const prefix = sharedPrefix();
    const viewer = await newPlayer(`${prefix}_viewer`);
    const kept = await newPlayer(`${prefix}_zkept`);
    const blockedCount = 55;
    const blockedIds: string[] = [];
    for (let start = 0; start < blockedCount; start += 11) {
      const batch = await Promise.all(
        Array.from({ length: Math.min(11, blockedCount - start) }, (_, offset) => {
          const index = String(start + offset).padStart(3, '0');
          return registerPlayer(platform.app, {
            email: `chat-own-db-${randomUUID()}@e2e.test`,
            username: `${prefix}_b${index}`,
            password: PASSWORD,
          });
        }),
      );
      blockedIds.push(...batch);
    }
    for (const blockedId of blockedIds) {
      const block = await chat.app.request('/chat/blocks', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: viewer.cookie },
        body: JSON.stringify({ blockedId }),
      });
      expect(block.status).toBe(200);
    }

    const res = await mentionSearch(viewer, prefix);

    expect(res.status).toBe(200);
    const mentions = MentionsSchema.parse(await res.json());
    expect(mentions.map((mention) => mention.userId)).toEqual([kept.userId]);
  }, 120_000);

  it('lists the online players of the room for an empty query, without the viewer or a blocked player', async () => {
    const prefix = sharedPrefix();
    const viewer = await newPlayer(`${prefix}_viewer`);
    const online = await newPlayer(`${prefix}_online`);
    const blockedOnline = await newPlayer(`${prefix}_blkon`);
    const offline = await newPlayer(`${prefix}_offline`);
    const block = await chat.app.request('/chat/blocks', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: viewer.cookie },
      body: JSON.stringify({ blockedId: blockedOnline.userId }),
    });
    expect(block.status).toBe(200);
    const presence = chat.container.get(CHAT_REALTIME_TRANSPORT).presence;
    for (const member of [viewer, online, blockedOnline]) {
      presence?.join(GLOBAL_CHANNEL, member.userId, randomUUID());
    }

    const res = await mentionSearch(viewer, '');

    expect(res.status).toBe(200);
    const ids = MentionsSchema.parse(await res.json()).map((mention) => mention.userId);
    expect(ids).toContain(online.userId);
    expect(ids).not.toContain(viewer.userId);
    expect(ids).not.toContain(blockedOnline.userId);
    expect(ids).not.toContain(offline.userId);
  });

  it('shows online staff to a staff viewer only, never to a player', async () => {
    const prefix = sharedPrefix();
    const staffViewer = await newPlayer(`${prefix}_boss`, 'admin');
    const onlineStaff = await newPlayer(`${prefix}_ops`, 'admin');
    const offlineStaff = await newPlayer(`${prefix}_off`, 'admin');
    const plain = await newPlayer(`${prefix}_plain`);
    const playerViewer = await newPlayer(`${prefix}_viewer`);
    chat.container
      .get(CHAT_REALTIME_TRANSPORT)
      .presence?.join(GLOBAL_CHANNEL, onlineStaff.userId, randomUUID());

    const asStaff = await mentionSearch(staffViewer, prefix);
    const asPlayer = await mentionSearch(playerViewer, prefix);

    expect(asStaff.status).toBe(200);
    expect(asPlayer.status).toBe(200);
    const staffSees = MentionsSchema.parse(await asStaff.json()).map((mention) => mention.userId);
    const playerSees = MentionsSchema.parse(await asPlayer.json()).map((mention) => mention.userId);
    expect(staffSees).toHaveLength(3);
    expect(staffSees).toEqual(
      expect.arrayContaining([onlineStaff.userId, plain.userId, playerViewer.userId]),
    );
    expect(staffSees).not.toContain(offlineStaff.userId);
    expect(playerSees).toEqual([plain.userId]);
  });

  it('hides self-excluded, closed, suspended and deactivated players from a typed search and an empty query', async () => {
    const prefix = sharedPrefix();
    const viewer = await newPlayer(`${prefix}_viewer`);
    const active = await newPlayer(`${prefix}_active`);
    const selfExcluded = await newPlayer(`${prefix}_selfex`);
    const closed = await newPlayer(`${prefix}_closed`);
    const suspended = await newPlayer(`${prefix}_susp`);
    const deactivated = await newPlayer(`${prefix}_deact`);
    const db = platform.app.container.get(DRIZZLE).db;
    await db
      .update(player)
      .set({ status: 'self_excluded' })
      .where(eq(player.userId, selfExcluded.userId));
    await db.update(player).set({ status: 'closed' }).where(eq(player.userId, closed.userId));
    await db.update(player).set({ status: 'suspended' }).where(eq(player.userId, suspended.userId));
    await db.update(user).set({ isActive: false }).where(eq(user.id, deactivated.userId));
    const presence = chat.container.get(CHAT_REALTIME_TRANSPORT).presence;
    for (const member of [active, selfExcluded, closed, suspended, deactivated]) {
      presence?.join(GLOBAL_CHANNEL, member.userId, randomUUID());
    }
    const hidden = [selfExcluded, closed, suspended, deactivated].map((member) => member.userId);

    const typed = await mentionSearch(viewer, prefix);
    const online = await mentionSearch(viewer, '');

    expect(typed.status).toBe(200);
    expect(online.status).toBe(200);
    const typedIds = MentionsSchema.parse(await typed.json()).map((mention) => mention.userId);
    const onlineIds = MentionsSchema.parse(await online.json()).map((mention) => mention.userId);
    expect(typedIds).toEqual([active.userId]);
    expect(onlineIds).toContain(active.userId);
    for (const id of hidden) {
      expect(onlineIds).not.toContain(id);
    }
  });

  it('drops an online player from an empty query as soon as they self-exclude, past the account cache', async () => {
    const prefix = sharedPrefix();
    const viewer = await newPlayer(`${prefix}_viewer`);
    const target = await newPlayer(`${prefix}_target`);
    chat.container
      .get(CHAT_REALTIME_TRANSPORT)
      .presence?.join(GLOBAL_CHANNEL, target.userId, randomUUID());

    const before = await mentionSearch(viewer, '');
    expect(before.status).toBe(200);
    expect(MentionsSchema.parse(await before.json()).map((m) => m.userId)).toContain(target.userId);
    await platform.app.container
      .get(DRIZZLE)
      .db.update(player)
      .set({ status: 'self_excluded' })
      .where(eq(player.userId, target.userId));

    const after = await mentionSearch(viewer, '');

    expect(after.status).toBe(200);
    expect(MentionsSchema.parse(await after.json()).map((m) => m.userId)).not.toContain(
      target.userId,
    );
  });

  it('answers 503 rather than 500 when the identity service cannot be reached', async () => {
    const prefix = sharedPrefix();
    const viewer = await newPlayer(`${prefix}_viewer`);
    await newPlayer(`${prefix}_other`);
    const warm = await mentionSearch(viewer, prefix);
    expect(warm.status).toBe(200);
    await stopServer(platformServer);

    try {
      const res = await mentionSearch(viewer, prefix);

      expect(res.status).toBe(503);
    } finally {
      platformServer = (await listen(platform.app, platformPort)).server;
    }
  });

  it('still finds an active match when more players than a search window holds are hidden', async () => {
    const prefix = sharedPrefix();
    const viewer = await newPlayer(`${prefix}_viewer`);
    const active = await newPlayer(`${prefix}_zactive`);
    const hiddenIds: string[] = [];
    for (let start = 0; start < 55; start += 11) {
      const batch = await Promise.all(
        Array.from({ length: 11 }, (_, offset) =>
          registerPlayer(platform.app, {
            email: `chat-own-db-${randomUUID()}@e2e.test`,
            username: `${prefix}_h${String(start + offset).padStart(3, '0')}`,
            password: PASSWORD,
          }),
        ),
      );
      hiddenIds.push(...batch);
    }
    const db = platform.app.container.get(DRIZZLE).db;
    await db
      .update(player)
      .set({ status: 'closed' })
      .where(inArray(player.userId, hiddenIds.slice(0, 14)));
    await db
      .update(user)
      .set({ isActive: false })
      .where(inArray(user.id, hiddenIds.slice(14, 28)));
    await db
      .update(user)
      .set({ rgBlocked: true })
      .where(inArray(user.id, hiddenIds.slice(28, 42)));
    await db
      .update(user)
      .set({ banned: true })
      .where(inArray(user.id, hiddenIds.slice(42)));

    const res = await mentionSearch(viewer, prefix);

    expect(res.status).toBe(200);
    const mentions = MentionsSchema.parse(await res.json());
    expect(mentions.map((mention) => mention.userId)).toEqual([active.userId]);
  }, 120_000);
});

describe('a staff session in a chat service on a database of its own', () => {
  it('carries the staff flag over the session resolver, serves chat and refuses a player route', async () => {
    const staff = await newPlayer(`${sharedPrefix()}_crew`, 'admin');
    const resolver = createInternalClient({
      baseUrl: `http://127.0.0.1:${platformPort}`,
      serviceName: CHAT_SERVICE_NAME,
      audience: 'monolith',
      secrets: INTERNAL_API_SECRET,
      timeoutMs: 5_000,
    });

    const resolved = SessionResolverWire.output.parse(
      await resolver.request('POST', SESSION_RESOLVER_ROUTE, { cookie: staff.cookie }),
    );
    expect(resolved.auth).toMatchObject({ userId: staff.userId, staff: true });

    expect((await mentionSearch(staff, 'zz')).status).toBe(200);

    const friends = await chat.app.request('/social/friends', {
      headers: { cookie: staff.cookie },
    });
    expect(friends.status).toBe(401);
    expect(await friends.json()).toMatchObject({
      data: { reason: 'staff_session_not_allowed' },
    });
  });
});
