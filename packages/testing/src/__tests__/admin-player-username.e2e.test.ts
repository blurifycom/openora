import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { DRIZZLE, loadExtensions } from '@openora/core/server';
import { auditLog } from '@openora/core/audit/schema';
import { user } from '@openora/core/pam/schema/identity';
import { player } from '@openora/core/pam/schema/profile';
import {
  asAdmin,
  bootE2e,
  closeE2e,
  flushAudit,
  newStaff,
  readJson,
  registerAndMaterializePlayer,
  uniqueUsername,
  type E2e,
  type TestClient,
} from '../index.js';
import { OPERATOR_RESERVED_USERNAME } from './support/test-reserved-usernames-plugin.js';

const reservedPlugin = {
  id: 'testing-reserved-usernames',
  path: fileURLToPath(new URL('./support/test-reserved-usernames-plugin.ts', import.meta.url)),
};

const BLOCKED = { reason: 'prohibited_language', field: 'username' };

let e2e: E2e;
let admin: TestClient;

const newPlayer = (username = uniqueUsername('player')) =>
  registerAndMaterializePlayer(e2e.app, { email: `rename-${randomUUID()}@e2e.test`, username });

const db = () => e2e.app.container.get(DRIZZLE).db;

const usernameOf = async (userId: string) => {
  const [row] = await db()
    .select({ username: user.username })
    .from(user)
    .where(eq(user.id, userId));
  return row?.username;
};

const seedLegacyBlockedName = async (userId: string) => {
  const legacy = uniqueUsername('Support');
  await db().update(user).set({ username: legacy }).where(eq(user.id, userId));
  return legacy;
};

const statusOf = async (playerId: string) => {
  const [row] = await db()
    .select({ status: player.status })
    .from(player)
    .where(eq(player.id, playerId));
  return row?.status;
};

const auditRows = async (playerId: string, action: string) => {
  await flushAudit(e2e.app);
  return db()
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.resourceId, playerId), eq(auditLog.action, action)));
};

const updateAudits = (playerId: string) => auditRows(playerId, 'admin.player.updated');

const refusedUpdateAudits = (playerId: string) => auditRows(playerId, 'admin.player.update');

const rename = (playerId: string, body: Record<string, unknown>, client = admin) =>
  client.patch(`/players/${playerId}`, body);

beforeAll(async () => {
  e2e = await bootE2e({ plugins: [...(await loadExtensions()), reservedPlugin] });
  admin = await asAdmin(e2e.app.app);
});

afterAll(async () => {
  await closeE2e(e2e);
});

describe('a staff rename of a player', () => {
  it.each([
    ['a built-in reserved name', 'support'],
    ['an offensive word', 'big_ass_1'],
    ['a reserved name in mixed case', 'Support'],
    ['a reserved name in upper case', 'SUPPORT'],
    ['a reserved word inside the name', 'support_team'],
    ['an operator-reserved name', `${OPERATOR_RESERVED_USERNAME}_1`],
  ])('refuses %s, keeps the old name and audits nothing', async (_case, username) => {
    const { userId, playerId } = await newPlayer();
    const before = await usernameOf(userId);

    const res = await rename(playerId, { username });

    expect(res.status).toBe(400);
    expect(await readJson(res)).toMatchObject({ code: 'BAD_REQUEST', data: BLOCKED });
    expect(await usernameOf(userId)).toBe(before);
    expect(await updateAudits(playerId)).toHaveLength(0);
    expect(await refusedUpdateAudits(playerId)).toEqual([
      expect.objectContaining({
        result: 'failure',
        after: expect.objectContaining({ errorCode: 'BAD_REQUEST' }),
      }),
    ]);
  });

  it('saves an allowed name and audits the change once', async () => {
    const { userId, playerId } = await newPlayer();
    const before = await usernameOf(userId);
    const username = uniqueUsername('lucky');

    const res = await rename(playerId, { username });

    expect(res.status).toBe(200);
    expect(await usernameOf(userId)).toBe(username);
    const audits = await updateAudits(playerId);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ before: { username: before }, after: { username } });
  });

  it('lets staff act on a player who already holds a blocked name', async () => {
    const { userId, playerId } = await newPlayer();
    const legacy = await seedLegacyBlockedName(userId);

    const res = await rename(playerId, { username: legacy.toLowerCase(), status: 'suspended' });

    expect(res.status).toBe(200);
    expect(await statusOf(playerId)).toBe('suspended');
    expect(await updateAudits(playerId)).toHaveLength(1);
  });

  it('accepts the player current name unchanged', async () => {
    const { userId, playerId } = await newPlayer();
    const before = await usernameOf(userId);

    const res = await rename(playerId, { username: before });

    expect(res.status).toBe(200);
    expect(await usernameOf(userId)).toBe(before);
  });

  it('refuses the whole update when the name is blocked, so the status stays', async () => {
    const { client, userId, playerId } = await newPlayer();
    const before = await usernameOf(userId);

    const res = await rename(playerId, { username: 'support', status: 'suspended' });

    expect(res.status).toBe(400);
    expect(await readJson(res)).toMatchObject({ code: 'BAD_REQUEST', data: BLOCKED });
    expect(await statusOf(playerId)).toBe('active');
    expect(await usernameOf(userId)).toBe(before);
    expect(await updateAudits(playerId)).toHaveLength(0);
    expect((await client.get('/profile')).status).toBe(200);
  });

  it('refuses a staff member without player update rights', async () => {
    const { userId, playerId } = await newPlayer();
    const before = await usernameOf(userId);
    const support = await newStaff(e2e.app, 'rename-support', 'customer-support-agent');

    const res = await rename(playerId, { username: uniqueUsername('lucky') }, support.client);

    expect(res.status).toBe(403);
    expect(await usernameOf(userId)).toBe(before);
  });

  it('answers 404 for an unknown player', async () => {
    const res = await rename(randomUUID(), { username: uniqueUsername('lucky') });

    expect(res.status).toBe(404);
  });

  it('answers 409 for a name another player holds', async () => {
    const taken = uniqueUsername('taken');
    await newPlayer(taken);
    const { userId, playerId } = await newPlayer();
    const before = await usernameOf(userId);

    const res = await rename(playerId, { username: taken });

    expect(res.status).toBe(409);
    expect(await usernameOf(userId)).toBe(before);
  });
});

describe('a player profile save', () => {
  it('treats a case-only difference from a legacy name as no rename', async () => {
    const { client, userId } = await newPlayer();
    const legacy = await seedLegacyBlockedName(userId);

    for (let attempt = 0; attempt < 6; attempt += 1) {
      const res = await client.patch('/profile', {
        username: legacy.toLowerCase(),
        bio: `bio ${attempt}`,
      });
      expect(res.status).toBe(200);
    }
    const [row] = await db()
      .select({ bio: player.bio })
      .from(player)
      .where(eq(player.userId, userId));
    expect(row?.bio).toBe('bio 5');
    expect(await usernameOf(userId)).toBe(legacy);
  });

  it('refuses a blocked new name before the rename rate limit counts it', async () => {
    const { client, userId } = await newPlayer();

    for (let attempt = 0; attempt < 6; attempt += 1) {
      const res = await client.patch('/profile', { username: 'support' });
      expect(res.status).toBe(400);
    }
    const username = uniqueUsername('lucky');
    expect((await client.patch('/profile', { username })).status).toBe(200);
    expect(await usernameOf(userId)).toBe(username);
  });
});
