import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DRIZZLE } from '@openora/core/server';
import { auditLog } from '@openora/core/audit/schema';
import { user } from '@openora/core/pam/schema/identity';
import {
  asAdmin,
  bootE2e,
  closeE2e,
  flushAudit,
  readJson,
  registerEligiblePlayer,
  type E2e,
  type TestClient,
} from '../index.js';

const GLOBAL_ROOM = '__global';

let e2e: E2e;
let admin: TestClient;

beforeAll(async () => {
  e2e = await bootE2e();
  admin = await asAdmin(e2e.app.app);
}, 120_000);

afterAll(() => closeE2e(e2e));

async function auditRows(action: string, resourceType: string, userId: string) {
  await flushAudit(e2e.app);
  return e2e.app.container
    .get(DRIZZLE)
    .db.select({ actorId: auditLog.actorId, after: auditLog.after })
    .from(auditLog)
    .where(and(eq(auditLog.action, action), eq(auditLog.resourceType, resourceType)))
    .then((rows) => rows.filter((row) => row.after?.userId === userId));
}

function messageToken() {
  return randomUUID().replaceAll(/\d/g, 'z');
}

async function adminUserId() {
  const [row] = await e2e.app.container
    .get(DRIZZLE)
    .db.select({ id: user.id })
    .from(user)
    .where(eq(user.email, 'admin@oss.dev'));
  if (!row) {
    throw new Error('seeded admin admin@oss.dev is missing');
  }
  return row.id;
}

async function privateRoomWith(owner: TestClient, member: TestClient, memberId: string) {
  const room = await readJson(
    await owner.post('/chat/rooms/private', { name: `room ${messageToken()}` }),
  );
  const invite = await readJson(
    await owner.post(`/chat/rooms/${room.id}/invites`, { userId: memberId }),
  );
  expect((await member.post(`/chat/invites/${invite.id}/accept`)).status).toBe(200);
  return room.id as string;
}

async function globalContents(client: TestClient): Promise<string[]> {
  const rows = await readJson(await client.get('/chat/global'));
  return rows.map((row: { content: string }) => row.content);
}

describe('chat moderation', () => {
  it('puts a player in view-only in the global room and lifts it', async () => {
    const target = await registerEligiblePlayer(e2e, 'mute-target');
    const bystander = await registerEligiblePlayer(e2e, 'mute-bystander');
    const before = `before-${messageToken()}`;
    const whileMuted = `muted-${messageToken()}`;
    const afterLift = `after-${messageToken()}`;
    expect((await target.client.post('/chat/global', { content: before })).status).toBe(200);

    const mute = await admin.post('/backoffice/chat/mutes', {
      userId: target.userId,
      roomId: GLOBAL_ROOM,
      reason: 'e2e view only',
      durationSeconds: null,
    });
    expect(mute.status).toBe(200);

    expect(
      (await target.client.post('/chat/global', { content: whileMuted })).status,
    ).toBeGreaterThanOrEqual(400);
    expect(await globalContents(target.client)).toContain(before);
    expect(await globalContents(bystander.client)).not.toContain(whileMuted);
    expect(
      (await bystander.client.post('/chat/global', { content: `bystander-${messageToken()}` }))
        .status,
    ).toBe(200);
    expect(await auditRows('chat.mute.created', 'chat_mute', target.userId)).toEqual([
      expect.objectContaining({
        actorId: await adminUserId(),
        after: expect.objectContaining({ reason: 'e2e view only' }),
      }),
    ]);

    const lift = await admin.post('/backoffice/chat/mutes/lift', {
      userId: target.userId,
      roomId: GLOBAL_ROOM,
    });
    expect(lift.status).toBe(200);
    expect((await target.client.post('/chat/global', { content: afterLift })).status).toBe(200);
    expect(await globalContents(bystander.client)).toContain(afterLift);
    expect(await auditRows('chat.mute.lifted', 'chat_mute', target.userId)).toEqual([
      expect.objectContaining({ actorId: await adminUserId() }),
    ]);
  });

  it('limits how often a player can post under a cooldown', async () => {
    const target = await registerEligiblePlayer(e2e, 'cool-target');
    const bystander = await registerEligiblePlayer(e2e, 'cool-bystander');
    const first = `first-${messageToken()}`;
    const tooSoon = `soon-${messageToken()}`;
    expect((await target.client.post('/chat/global', { content: first })).status).toBe(200);

    const cooldown = await admin.post('/backoffice/chat/cooldowns', {
      userId: target.userId,
      roomId: GLOBAL_ROOM,
      reason: 'e2e cooldown',
      durationSeconds: null,
      cooldownSeconds: 60,
    });
    expect(cooldown.status).toBe(200);

    const refused = await target.client.post('/chat/global', { content: tooSoon });
    expect(refused.status).toBe(403);
    const body = await readJson(refused);
    expect(body.data?.reason).toBe('slow_mode');
    expect(body.data?.retryAfterMs).toBeGreaterThan(0);
    expect(await globalContents(bystander.client)).not.toContain(tooSoon);
    expect(
      (await bystander.client.post('/chat/global', { content: `bystander-${messageToken()}` }))
        .status,
    ).toBe(200);
    expect(await auditRows('chat.cooldown.created', 'chat_player_cooldown', target.userId)).toEqual(
      [expect.objectContaining({ actorId: await adminUserId() })],
    );
  });

  it('applies a bulk mute to every global channel for that player only', async () => {
    const target = await registerEligiblePlayer(e2e, 'bulk-target');
    const bystander = await registerEligiblePlayer(e2e, 'bulk-bystander');
    const privateRoomId = await privateRoomWith(bystander.client, target.client, target.userId);
    const spoken = `global-${messageToken()}`;
    const blocked = `blocked-${messageToken()}`;
    const bystanderLine = `bystander-${messageToken()}`;
    const privateLine = `private-${messageToken()}`;
    expect((await target.client.post('/chat/global', { content: spoken })).status).toBe(200);

    const mute = await admin.post('/backoffice/chat/mutes', {
      userId: target.userId,
      roomId: '__all_public',
      reason: 'e2e bulk view only',
      durationSeconds: null,
    });
    expect(mute.status).toBe(200);

    expect(
      (await target.client.post('/chat/global', { content: blocked })).status,
    ).toBeGreaterThanOrEqual(400);
    const line = await readJson(
      await bystander.client.post('/chat/global', { content: bystanderLine }),
    );
    expect(line.content).toBe(bystanderLine);
    expect(
      (await target.client.post(`/chat/rooms/${privateRoomId}/messages`, { content: privateLine }))
        .status,
    ).toBe(200);
    expect(await globalContents(bystander.client)).not.toContain(blocked);
    expect(await auditRows('chat.mute.created', 'chat_mute', target.userId)).toEqual([
      expect.objectContaining({
        actorId: await adminUserId(),
        after: expect.objectContaining({ scope: '__all_public' }),
      }),
    ]);

    expect((await admin.del(`/backoffice/chat/messages/${line.id}`)).status).toBe(200);
    expect(await globalContents(target.client)).not.toContain(bystanderLine);
    await flushAudit(e2e.app);
    const deletions = await e2e.app.container
      .get(DRIZZLE)
      .db.select({ actorId: auditLog.actorId, before: auditLog.before })
      .from(auditLog)
      .where(and(eq(auditLog.action, 'chat.message.deleted'), eq(auditLog.resourceId, line.id)));
    expect(deletions).toEqual([
      expect.objectContaining({
        actorId: await adminUserId(),
        before: expect.objectContaining({ userId: bystander.userId }),
      }),
    ]);
  });

  it('pages a room history by the limit sent as a query string', async () => {
    const owner = await registerEligiblePlayer(e2e, 'page-owner');
    const member = await registerEligiblePlayer(e2e, 'page-member');
    const roomId = await privateRoomWith(owner.client, member.client, member.userId);
    const contents = [
      `page-first-${messageToken()}`,
      `page-second-${messageToken()}`,
      `page-third-${messageToken()}`,
    ];
    for (const content of contents) {
      expect((await owner.client.post(`/chat/rooms/${roomId}/messages`, { content })).status).toBe(
        200,
      );
    }

    const page = await member.client.get(`/chat/rooms/${roomId}/messages?limit=2`);
    expect(page.status).toBe(200);
    const rows = (await readJson(page)) as { content: string }[];
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(contents).toContain(row.content);
    }
    expect((await member.client.get(`/chat/rooms/${roomId}/messages?limit=101`)).status).toBe(400);
    expect((await member.client.get(`/chat/rooms/${roomId}/messages?limit=all`)).status).toBe(400);
  });
});
