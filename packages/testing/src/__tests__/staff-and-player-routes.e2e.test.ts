import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { DRIZZLE, EVENT_BUS, eventOutbox, loadExtensions } from '@openora/core/server';
import { auditLog } from '@openora/core/audit/schema';
import { IssuedMcpTokenSchema } from '@openora/core/iam/contract';
import { adminRole, adminRoleAssignment, adminRolePermission } from '@openora/core/iam/schema';
import { user } from '@openora/core/pam/schema/identity';
import { notification } from '@openora/core/engagement/schema/notifications';
import {
  asAdmin,
  asPlayer,
  bootE2e,
  closeE2e,
  eventually,
  flushAudit,
  newPlayer,
  readJson,
  registerEligiblePlayer,
  type E2e,
  type TestClient,
} from '../index.js';

let e2e: E2e;
let admin: TestClient;
let outsider: TestClient;

const db = () => e2e.app.container.get(DRIZZLE).db;

const IP = '203.0.113.9';

async function ok(res: Response | Promise<Response>) {
  const response = await res;
  const body = await response.text();
  expect(response.status, body).toBe(200);
  return JSON.parse(body);
}

async function status(res: Response | Promise<Response>) {
  return (await res).status;
}

const fromIp = (client: TestClient, method: string, path: string, body?: unknown) =>
  client.request(path, {
    method,
    headers: { 'content-type': 'application/json', 'x-real-ip': IP, 'x-forwarded-for': IP },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

async function auditFor(resourceId: string) {
  await flushAudit(e2e.app);
  return db().select().from(auditLog).where(eq(auditLog.resourceId, resourceId));
}

beforeAll(async () => {
  e2e = await bootE2e({
    plugins: [
      ...(await loadExtensions()),
      {
        id: 'testing-mcp-enabled-config',
        path: fileURLToPath(
          new URL('./support/test-mcp-enabled-config-plugin.ts', import.meta.url),
        ),
      },
    ],
  });
  admin = await asAdmin(e2e.app.app);
  const roleId = randomUUID();
  await db()
    .insert(adminRole)
    .values({ id: roleId, name: `content only ${roleId}`, isSuperAdmin: false });
  await db().insert(adminRolePermission).values({ roleId, resource: 'content', level: 'read' });
  const staff = await newPlayer(e2e.app, 'routes-outsider');
  await db().update(user).set({ role: 'admin' }).where(eq(user.id, staff.userId));
  await db().insert(adminRoleAssignment).values({ userId: staff.userId, roleId });
  outsider = await asPlayer(e2e.app.app, { email: staff.email });
}, 120_000);

afterAll(() => closeE2e(e2e));

describe('iam', () => {
  it('refuses role changes without the permission and lets an admin run the role lifecycle', async () => {
    const target = await newPlayer(e2e.app, 'routes-iam');
    await db().update(user).set({ role: 'admin' }).where(eq(user.id, target.userId));
    expect(await status(outsider.post('/iam/roles', { name: `x ${randomUUID()}` }))).toBe(403);

    const role = await ok(admin.post('/iam/roles', { name: `routes ${randomUUID()}` }));
    const assignment = { userId: target.userId, roleId: role.id };

    expect(await status(outsider.post('/iam/assignments', assignment))).toBe(403);
    expect(await status(outsider.patch(`/iam/roles/${role.id}`, { name: 'nope' }))).toBe(403);
    expect(await status(outsider.del(`/iam/roles/${role.id}`))).toBe(403);

    await ok(admin.post('/iam/assignments', assignment));
    const listed = await ok(admin.get(`/iam/assignments?userId=${target.userId}`));
    expect(listed.items.map((row: { roleId: string }) => row.roleId)).toContain(role.id);

    const removed = await admin.request('/iam/assignments', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(assignment),
    });
    await ok(removed);
    const after = await ok(admin.get(`/iam/assignments?userId=${target.userId}`));
    expect(after.items).toEqual([]);
  });

  it('creates, lists and revokes an MCP token', async () => {
    const { id } = IssuedMcpTokenSchema.parse(
      await ok(
        admin.post('/iam/my-mcp-tokens', { label: 'routes', currentPassword: 'password1234' }),
      ),
    );
    const mine = await ok(admin.get('/iam/my-mcp-tokens'));
    expect(mine.items).toEqual(expect.arrayContaining([expect.objectContaining({ id })]));
    await ok(admin.post(`/iam/my-mcp-tokens/${id}/revoke`));
    const after = await ok(admin.get('/iam/my-mcp-tokens'));
    expect(after.items.find((row: { id: string }) => row.id === id).status).toBe('revoked');
  });
});

describe('tag', () => {
  it('creates, assigns once, removes, and refuses a player', async () => {
    const player = await registerEligiblePlayer(e2e, 'routes-tag');
    await admin.del('/tag/test_account');
    await ok(admin.post('/tag', { key: 'test_account', isSticky: false }));
    const body = { tagKey: 'test_account', assignReason: 'routes walk', assignActor: 'manual' };
    const path = `/player/${player.playerId}/player-tag`;

    expect(await status(player.client.post(path, body))).toBe(403);
    expect(await status(player.client.post('/tag', { key: 'vip' }))).toBe(403);

    await ok(admin.post(path, body));
    const second = await admin.post(path, body);
    expect(second.status).toBe(409);
    const listed = await ok(admin.get(path));
    expect(
      listed.items.filter((row: { tag: { key: string } }) => row.tag.key === 'test_account'),
    ).toHaveLength(1);

    await ok(
      admin.request(`${path}/test_account`, {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ removalActor: 'manual', removalReason: 'routes done' }),
      }),
    );
    const after = await ok(admin.get(path));
    expect(
      after.items.filter((row: { tag: { key: string } }) => row.tag.key === 'test_account'),
    ).toEqual([]);
  });
});

describe('social', () => {
  it('declines a request, blocks a player and answers 401 without a session', async () => {
    const a = await registerEligiblePlayer(e2e, 'routes-soc-a');
    const b = await registerEligiblePlayer(e2e, 'routes-soc-b');
    const request = await ok(a.client.post('/social/friend-requests', { targetUserId: b.userId }));
    await ok(b.client.post(`/social/friend-requests/${request.id}/decline`));
    expect((await ok(b.client.get('/social/friends'))).items).toEqual([]);
    expect((await ok(b.client.get('/social/friend-requests?direction=incoming'))).items).toEqual(
      [],
    );

    await ok(b.client.post('/chat/blocks', { blockedId: a.userId }));
    expect(await status(a.client.post('/social/friend-requests', { targetUserId: b.userId }))).toBe(
      409,
    );
    expect(await status(e2e.app.app.request('/social/friends'))).toBe(401);
  });
});

describe('player-management and profile', () => {
  it('lists with search and paging, updates with an audit row, and 404s a wrong id', async () => {
    const tag = `rt${randomUUID().slice(0, 6)}`;
    const first = await newPlayer(e2e.app, `${tag}-one`);
    await newPlayer(e2e.app, `${tag}-two`);
    const page = await ok(admin.get(`/players?search=${tag}&limit=1&page=1`));
    expect(page.total).toBe(2);
    expect(page.items).toHaveLength(1);
    const next = await ok(admin.get(`/players?search=${tag}&limit=1&page=2`));
    expect(next.items).toHaveLength(1);
    expect(next.items[0].id).not.toBe(page.items[0].id);

    await ok(admin.patch(`/players/${first.playerId}`, { level: 7 }));
    expect((await ok(admin.get(`/players/${first.playerId}`))).level).toBe(7);
    expect(await auditFor(first.playerId)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: 'admin.player.updated', actorType: 'admin' }),
      ]),
    );
    expect(await status(admin.patch(`/players/${randomUUID()}`, { level: 1 }))).toBe(404);
    expect(await status(outsider.patch(`/players/${first.playerId}`, { level: 2 }))).toBe(403);
  });

  it('reads and updates the own profile', async () => {
    const player = await registerEligiblePlayer(e2e, 'routes-profile');
    await ok(player.client.patch('/profile', { firstName: 'Stage' }));
    expect((await ok(player.client.get('/profile'))).firstName).toBe('Stage');
  });
});

describe('support-chat', () => {
  it('guards the session and history routes', async () => {
    const player = await registerEligiblePlayer(e2e, 'routes-support');
    const history = `/support-chat/admin/players/${player.userId}/history`;
    expect(await status(e2e.app.app.request('/support-chat/session', { method: 'POST' }))).toBe(
      401,
    );
    expect(await status(e2e.app.app.request(history))).toBe(401);
    expect(await status(player.client.get(history))).toBe(403);
    for (const res of [
      await player.client.post('/support-chat/session'),
      await admin.get(history),
    ]) {
      expect(res.status).toBe(503);
      expect(await readJson(res)).toMatchObject({ data: { reason: 'not_configured' } });
    }
  });
});

describe('private chat rooms', () => {
  it('runs invite, message, rules, mute and ban, and hides the room from a non-member', async () => {
    const owner = await registerEligiblePlayer(e2e, 'routes-owner');
    const guest = await registerEligiblePlayer(e2e, 'routes-guest');
    const decliner = await registerEligiblePlayer(e2e, 'routes-decliner');
    const room = await ok(owner.client.post('/chat/rooms/private', { name: 'routes room' }));
    const base = `/chat/rooms/${room.id}`;

    const invite = await ok(owner.client.post(`${base}/invites`, { userId: guest.userId }));
    await ok(guest.client.post(`/chat/invites/${invite.id}/accept`));
    const second = await ok(owner.client.post(`${base}/invites`, { userId: decliner.userId }));
    await ok(decliner.client.post(`/chat/invites/${second.id}/decline`));

    await ok(guest.client.post(`${base}/messages`, { content: 'hello routes' }));
    expect(await status(decliner.client.get(`${base}/messages`))).toBe(403);
    expect(await status(decliner.client.get(base))).toBe(403);

    const rule = await ok(owner.client.post(`${base}/rules`, { content: 'be kind' }));
    const edited = await ok(owner.client.patch(`${base}/rules/${rule.id}`, { content: 'kinder' }));
    expect(edited.content).toBe('kinder');
    await ok(owner.client.del(`${base}/rules/${rule.id}`));
    expect(await ok(owner.client.get(`${base}/rules`))).toEqual([]);

    const target = { userId: guest.userId };
    await ok(owner.client.post(`${base}/mute`, { ...target, reason: 'routes' }));
    const refused = await guest.client.post(`${base}/messages`, { content: 'muted now' });
    const refusal = await readJson(refused);
    expect(refused.status).toBe(403);
    expect(refusal).toMatchObject({ code: 'FORBIDDEN', data: { reason: 'muted' } });
    await ok(owner.client.post(`${base}/mute/lift`, target));
    await ok(guest.client.post(`${base}/messages`, { content: 'back again' }));

    await ok(owner.client.post(`${base}/ban`, { ...target, reason: 'routes' }));
    expect(await status(guest.client.post(`${base}/messages`, { content: 'banned' }))).toBe(403);
    await ok(owner.client.post(`${base}/ban/lift`, target));
    const blocked = await ok(owner.client.get(`${base}/blocked-users`));
    expect(
      blocked.filter((row: { userId: string; liftedAt: string | null }) => !row.liftedAt),
    ).toEqual([]);
  });

  it('writes audit rows with actor and ip for an admin room create, update and delete', async () => {
    const slug = `routes-${randomUUID().slice(0, 8)}`;
    const room = await ok(
      fromIp(admin, 'POST', '/backoffice/chat/rooms', {
        name: slug,
        slug,
        category: 'regions',
      }),
    );
    await ok(fromIp(admin, 'PATCH', `/backoffice/chat/rooms/${room.id}`, { name: `${slug} 2` }));
    await ok(fromIp(admin, 'DELETE', `/backoffice/chat/rooms/${room.id}`));
    await eventually(async () => (await auditFor(room.id)).length >= 3);
    const rows = await auditFor(room.id);
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.actorId).toBeTruthy();
      expect(row.ip).toBe(IP);
    }
  });
});

describe('notifications', () => {
  const rowsFor = (userId: string, type: string) =>
    db()
      .select()
      .from(notification)
      .where(and(eq(notification.userId, userId), eq(notification.type, type)));

  async function redeliver(eventId: string) {
    await db()
      .update(eventOutbox)
      .set({ publishedAt: null, claimedAt: null })
      .where(eq(eventOutbox.eventId, eventId));
    await eventually(async () => {
      const [row] = await db().select().from(eventOutbox).where(eq(eventOutbox.eventId, eventId));
      return Boolean(row?.publishedAt);
    });
    const sentinel = randomUUID();
    await db().transaction((tx) =>
      e2e.app.container.get(EVENT_BUS).emitInTransaction(tx, 'wallet.deposit.completed', {
        userId: sentinel,
        playerId: null,
        transactionId: randomUUID(),
        amount: '1',
        currency: 'EUR',
      }),
    );
    await eventually(async () => (await rowsFor(sentinel, 'deposit.completed')).length === 1);
  }

  async function onceThroughRedelivery(userId: string, type: string) {
    await eventually(async () => (await rowsFor(userId, type)).length > 0);
    const [row] = await rowsFor(userId, type);
    await redeliver(row!.eventId!);
    expect(await rowsFor(userId, type)).toHaveLength(1);
  }

  it('gives one notification for a social, a wallet and a promo event', async () => {
    const a = await registerEligiblePlayer(e2e, 'routes-note-a');
    const b = await registerEligiblePlayer(e2e, 'routes-note-b');
    await ok(a.client.post('/social/friend-requests', { targetUserId: b.userId }));
    await onceThroughRedelivery(b.userId, 'social.friend_request.received');

    const bus = e2e.app.container.get(EVENT_BUS);
    await db().transaction((tx) =>
      bus.emitInTransaction(tx, 'wallet.deposit.completed', {
        userId: a.userId,
        playerId: a.playerId,
        transactionId: randomUUID(),
        amount: '10',
        currency: 'EUR',
      }),
    );
    await onceThroughRedelivery(a.userId, 'deposit.completed');

    await db().transaction((tx) =>
      bus.emitInTransaction(tx, 'promo.bonus.granted', {
        userId: a.userId,
        grantId: randomUUID(),
        currency: 'EUR',
        grantedAmount: '5',
        wageringRequired: '50',
        source: 'gift',
        offerId: null,
      }),
    );
    await onceThroughRedelivery(a.userId, 'promo.bonus.granted');
  });
});
