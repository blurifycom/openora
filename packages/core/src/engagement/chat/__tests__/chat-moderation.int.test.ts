import { randomUUID } from 'node:crypto';
import { createRouterClient } from '@orpc/server';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createAdminGuard,
  createRedisRateLimiter,
  createSseClientAuthorizer,
} from '@openora/core/server';
import { drainAuditOutbox, listAudit } from '@openora/core/audit/server';
import { user } from '@openora/core/pam/schema/identity';
import { engagementFlowHarness } from '../../../testing/engagement-flow-harness.js';
import {
  createTestDb,
  createTestRedis,
  type TestDb,
  type TestRedis,
} from '../../../testing/real-infra.js';
import { seedPlayerWithUser, seedUser } from '../../../testing/seed-player.js';
import { createChatRouter } from '../router/index.js';
import {
  chatMessage,
  chatMute,
  chatPlatformBan,
  chatPlayerCooldown,
  chatRoom,
  chatRoomMember,
} from '../schema/index.js';
import {
  recordLapsedRow,
  sweepExpiredModeration,
} from '../service/moderation/sweep-expired-moderation.js';
import { createChatModeration } from '../wiring/moderation.js';
import type { ChatModeration } from '@openora/core/contracts';

import { createRoomInviteDeps } from '../service/membership/room-invite-deps.js';
import {
  createMembershipDeps,
  type MembershipDeps,
  createChatDeps,
} from '../service/shared/deps.js';
import { handleAccountClosed } from '../service/membership/handle-account-closed.js';

let db: TestDb;
let redis: TestRedis;
let harness: ReturnType<typeof engagementFlowHarness>;
let moderation: ChatModeration;
let membership: MembershipDeps;
let router: ReturnType<typeof createChatRouter>;

const clientMeta = { ip: null, userAgent: null };

beforeAll(async () => {
  db = await createTestDb();
  redis = await createTestRedis();
  const { drizzle } = db;
  harness = engagementFlowHarness(db, redis);
  const { accounts, audit, events, identity, realtime } = harness;
  moderation = createChatModeration({
    drizzle: drizzle,
    transport: realtime,
    audit: audit,
    events: events,
  });
  membership = createMembershipDeps(drizzle, events, audit, realtime, accounts);
  const chat = createChatDeps({
    drizzle,
    events,
    audit,
    transport: realtime,
    accounts,
    moderation,
    allowedAttachmentHosts: [],
    profanityFilter: true,
    contextSendPolicy: { check: async () => ({ allowed: true }) },
  });
  router = createChatRouter({
    chatService: chat,
    membershipService: membership,
    inviteService: createRoomInviteDeps(drizzle, events, accounts, membership),
    roomBanService: { drizzle, events, audit, transport: realtime, identityReader: identity },
    roomMuteService: { drizzle, audit },
    restrictionService: { drizzle, accounts },
    moderationService: moderation,
    authorizer: createSseClientAuthorizer({}),
    adminGuard: createAdminGuard({ drizzle, sessions: undefined }),
    limiter: createRedisRateLimiter({ client: redis.client }),
  });
});

afterAll(async () => {
  await Promise.all([harness?.close(), db?.drop()]);
  await redis?.quit();
});

const listAuditOf = (q: string) =>
  listAudit(
    { drizzle: db.drizzle, identityReader: harness.identity, auditDrizzle: db.drizzle },
    { q, page: 1, limit: 50 },
  );

const chatClient = (userId: string) =>
  createRouterClient(router, {
    context: { request: { headers: {} }, clientMeta, auth: { userId } },
  });

async function seedRoom(isPublic: boolean, creatorId?: string) {
  const id = randomUUID();
  await db.drizzle.db
    .insert(chatRoom)
    .values({ id, slug: id, name: 'Chat room', isPublic, creatorId });
  return id;
}

describe('chat moderation', () => {
  it('blocks public posting with a public ban and private posting with an all-chat ban', async () => {
    const [{ account }, admin] = await Promise.all([seedPlayerWithUser(db), seedUser(db)]);
    const [publicRoom, privateRoom] = await Promise.all([seedRoom(true), seedRoom(false)]);
    await db.drizzle.db.insert(chatRoomMember).values({ roomId: privateRoom, userId: account.id });
    const client = chatClient(account.id);
    const ban = { actorId: admin.id, userId: account.id, reason: 'Moderation', ...clientMeta };

    await moderation.ban({ ...ban, roomId: '__all_public', durationSeconds: 60 });
    await expect(client.getGlobalMessages()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(client.sendGlobalMessage({ content: 'Global chat' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(
      client.sendRoomMessage({ roomId: publicRoom, content: 'Public chat' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const privateMessage = await client.sendRoomMessage({
      roomId: privateRoom,
      content: 'Private chat',
    });

    await moderation.ban({ ...ban, roomId: '__all', durationSeconds: 60 });
    await expect(
      client.sendRoomMessage({ roomId: publicRoom, content: 'Public chat blocked' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      client.sendRoomMessage({ roomId: privateRoom, content: 'Private chat blocked' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const rows = await db.drizzle.db
      .select({ id: chatMessage.id })
      .from(chatMessage)
      .where(eq(chatMessage.userId, account.id));
    expect(rows).toEqual([{ id: privateMessage.id }]);
  });

  it('replaces the previous expiry on re-ban and restores access when the new ban expires', async () => {
    const [{ account }, admin] = await Promise.all([seedPlayerWithUser(db), seedUser(db)]);
    const client = chatClient(account.id);
    const ban = {
      userId: account.id,
      actorId: admin.id,
      roomId: '__all',
      reason: 'Moderation',
      ...clientMeta,
    } as const;
    await moderation.ban({ ...ban, durationSeconds: 3600 });
    const [original] = await moderation.listBans([account.id]);
    const before = Date.now();
    await moderation.ban({ ...ban, durationSeconds: 60 });
    const active = await moderation.listBans([account.id]);
    expect(active).toHaveLength(1);
    const [replacement] = active;
    expect(replacement?.id).not.toBe(original?.id);
    expect(replacement?.bannedUntil).not.toBeNull();
    const expiry = Date.parse(replacement?.bannedUntil ?? '');
    expect(expiry).toBeGreaterThanOrEqual(before + 60_000);
    expect(expiry).toBeLessThanOrEqual(Date.now() + 60_000);
    await expect(client.getGlobalMessages()).rejects.toMatchObject({ code: 'FORBIDDEN' });

    await db.drizzle.db
      .update(chatPlatformBan)
      .set({ expiresAt: new Date(0) })
      .where(eq(chatPlatformBan.id, replacement.id));

    expect(await moderation.listBans([account.id])).toEqual([]);
    await expect(client.getGlobalMessages()).resolves.toBeInstanceOf(Array);
    const sent = await client.sendGlobalMessage({ content: 'Global chat restored' });
    const [row] = await db.drizzle.db.select().from(chatMessage).where(eq(chatMessage.id, sent.id));
    expect(row).toMatchObject({ userId: account.id, roomId: null });
  });

  it('refuses a moderator kicking the owner and transfers ownership to the earliest-appointed moderator after deactivation', async () => {
    const [owner, first, second] = await Promise.all([seedUser(db), seedUser(db), seedUser(db)]);
    const roomId = await seedRoom(false, owner.id);
    await db.drizzle.db.insert(chatRoomMember).values([
      { roomId, userId: owner.id, role: 'owner' },
      {
        roomId,
        userId: second.id,
        role: 'moderator',
        roleAssignedAt: new Date(2000),
        joinedAt: new Date(1000),
      },
      {
        roomId,
        userId: first.id,
        role: 'moderator',
        roleAssignedAt: new Date(1000),
        joinedAt: new Date(2000),
      },
    ]);
    await expect(
      chatClient(first.id).removeMember({ roomId, userId: owner.id }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const roomRows = () =>
      db.drizzle.db.select().from(chatRoomMember).where(eq(chatRoomMember.roomId, roomId));
    expect((await roomRows()).find((row) => row.userId === owner.id)?.role).toBe('owner');

    await db.drizzle.db.update(user).set({ isActive: false }).where(eq(user.id, owner.id));
    const closedAt = new Date();
    await handleAccountClosed(membership, { userId: owner.id, closedAt });

    const rows = await roomRows();
    expect(rows.filter((row) => row.role === 'owner').map((row) => row.userId)).toEqual([first.id]);
    expect(rows.find((row) => row.userId === owner.id)?.accountClosedAt).toEqual(closedAt);
    const [room] = await db.drizzle.db.select().from(chatRoom).where(eq(chatRoom.id, roomId));
    expect(room?.creatorId).toBe(first.id);
  });

  it('limits a player to ten messages across rooms in the current window', async () => {
    const { account } = await seedPlayerWithUser(db);
    const [first, second] = await Promise.all([seedRoom(true), seedRoom(true)]);
    const client = chatClient(account.id);
    for (let index = 0; index < 10; index++) {
      await client.sendRoomMessage({ roomId: first, content: `Chat message ${index}` });
    }
    await expect(
      client.sendRoomMessage({ roomId: second, content: 'Switching rooms' }),
    ).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    const messages = await db.drizzle.db
      .select()
      .from(chatMessage)
      .where(eq(chatMessage.userId, account.id));
    expect(messages).toHaveLength(10);
    expect(messages.every((message) => message.roomId === first)).toBe(true);
  });

  it('finds the expiry entries of a lapsed mute, cooldown and ban by the player id, once per penalty', async () => {
    const [a, b, admin] = await Promise.all([seedUser(db), seedUser(db), seedUser(db)]);
    const lapsed = new Date(Date.now() - 60_000);
    const penalty = (userId: string, expiresAt: Date | null = lapsed) => ({
      userId,
      reason: 'Moderation',
      expiresAt,
    });
    const [[mute], [cooldown], [ban], [bBan], [permanent]] = await Promise.all([
      db.drizzle.db
        .insert(chatMute)
        .values({ ...penalty(a.id), mutedBy: admin.id })
        .returning({ id: chatMute.id }),
      db.drizzle.db
        .insert(chatPlayerCooldown)
        .values({ ...penalty(a.id), scope: '__global', cooldownSeconds: 30, createdBy: admin.id })
        .returning({ id: chatPlayerCooldown.id }),
      db.drizzle.db
        .insert(chatPlatformBan)
        .values({ ...penalty(a.id), bannedBy: admin.id })
        .returning({ id: chatPlatformBan.id }),
      db.drizzle.db
        .insert(chatPlatformBan)
        .values({ ...penalty(b.id), bannedBy: admin.id })
        .returning({ id: chatPlatformBan.id }),
      db.drizzle.db
        .insert(chatMute)
        .values({ ...penalty(b.id, null), scope: '__all', mutedBy: admin.id })
        .returning({ id: chatMute.id }),
    ]);
    const expiry = { drizzle: db.drizzle, audit: harness.audit };

    await sweepExpiredModeration(expiry);
    await sweepExpiredModeration(expiry);
    await drainAuditOutbox(db.drizzle.db);

    const search = async (q: string) =>
      (await listAuditOf(q)).items.filter(({ action }) => action.endsWith('.expired'));
    const forA = await search(a.id);
    expect(forA.map(({ action, resourceId }) => ({ action, resourceId }))).toEqual(
      expect.arrayContaining([
        { action: 'chat.mute.expired', resourceId: mute?.id },
        { action: 'chat.cooldown.expired', resourceId: cooldown?.id },
        { action: 'chat.platform_ban.expired', resourceId: ban?.id },
      ]),
    );
    expect(forA).toHaveLength(3);
    const forB = await search(b.id);
    expect(forB.map(({ resourceId }) => resourceId)).toEqual([bBan?.id]);
    const [permanentRow] = await db.drizzle.db
      .select({ expiryRecordedAt: chatMute.expiryRecordedAt })
      .from(chatMute)
      .where(eq(chatMute.id, permanent?.id ?? ''));
    expect(permanentRow?.expiryRecordedAt).toBeNull();
  });

  it('records a penalty once when a second sweep selected it before the first claimed it', async () => {
    const [player, admin] = await Promise.all([seedUser(db), seedUser(db)]);
    const [row] = await db.drizzle.db
      .insert(chatMute)
      .values({
        userId: player.id,
        mutedBy: admin.id,
        reason: 'Moderation',
        expiresAt: new Date(Date.now() - 60_000),
      })
      .returning();
    if (!row) {
      throw new Error('mute not inserted');
    }
    const expiry = { drizzle: db.drizzle, audit: harness.audit };

    await sweepExpiredModeration(expiry);
    const claimedByOverlappingSweep = await recordLapsedRow(
      expiry,
      { table: chatMute, action: 'chat.mute.expired', resourceType: 'chat_mute' },
      row,
    );
    await drainAuditOutbox(db.drizzle.db);

    expect(claimedByOverlappingSweep).toBe(false);
    const { items } = await listAuditOf(player.id);
    expect(items.filter(({ action }) => action === 'chat.mute.expired')).toHaveLength(1);
  });
});
