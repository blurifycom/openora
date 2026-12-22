import type { DrizzleDb } from '@openora/core/server';
import {
  chatRoom,
  chatRoomMember,
  chatRoomConfiguration,
  chatRoomRule,
  chatMessage,
  chatUserBlock,
  chatUserIgnore,
} from '@openora/core/engagement/schema/chat';
import { CHAT_ROOMS, CHAT_RULES, GLOBAL_CHAT } from './fixtures.js';
import { pick, seedJoinCode } from './random.js';

type ChatAuthor = { id: string; displayName: string };

type DemoChatInput = {
  db: DrizzleDb;
  rng: () => number;
  now: number;
  adminUser: { id: string };
  chatAuthors: readonly ChatAuthor[];
};

async function insertDemoRooms({ db, adminUser }: DemoChatInput) {
  const insertedRooms = await db
    .insert(chatRoom)
    .values(
      CHAT_ROOMS.map((r, index) => ({
        name: r.name,
        slug: r.slug,
        category: r.category,
        isPublic: r.isPublic ?? true,
        joinCode: r.joinCode ?? seedJoinCode(index),
        creatorId: r.category === 'private-channels' ? null : adminUser.id,
      })),
    )
    .returning();
  await db.insert(chatRoomConfiguration).values(
    insertedRooms.map((room) => ({
      roomId: room.id,
      slowMode: false,
      slowModeSeconds: 0,
      readOnlyMode: false,
      onlyInvitedCanJoin: false,
      lockRoom: false,
      moderatorInvite: false,
    })),
  );

  await db.insert(chatRoomRule).values(
    insertedRooms.flatMap((room) => {
      const ruleCount = room.isPublic ? CHAT_RULES.length : 3;
      return CHAT_RULES.slice(0, ruleCount).map((content, index) => ({
        roomId: room.id,
        createdBy: adminUser.id,
        orderNum: index + 1,
        content,
      }));
    }),
  );

  const adminOwnedRooms = insertedRooms
    .filter((room) => room.isPublic || room.creatorId === adminUser.id)
    .map((room) => ({ roomId: room.id, userId: adminUser.id, role: 'owner' as const }));
  if (adminOwnedRooms.length > 0) {
    await db.insert(chatRoomMember).values(adminOwnedRooms);
  }
  return insertedRooms;
}

async function insertDemoMessages(
  { db, rng, now, chatAuthors }: DemoChatInput,
  insertedRooms: Awaited<ReturnType<typeof insertDemoRooms>>,
) {
  const roomMessageRows: (typeof chatMessage.$inferInsert)[] = insertedRooms.flatMap((room) => {
    const def = CHAT_ROOMS.find((r) => r.slug === room.slug);
    const messages = def?.messages ?? [];
    return messages.map((content, idx) => {
      const author = pick(rng, chatAuthors);
      return {
        roomId: room.id,
        userId: author.id,
        username: author.displayName,
        content,
        createdAt: new Date(now - (messages.length - idx) * 15 * 60_000),
      };
    });
  });

  const globalMessageRows: (typeof chatMessage.$inferInsert)[] = GLOBAL_CHAT.map((content, idx) => {
    const author = pick(rng, chatAuthors);
    return {
      roomId: null,
      userId: author.id,
      username: author.displayName,
      content,
      createdAt: new Date(now - (GLOBAL_CHAT.length - idx) * 10 * 60_000),
    };
  });

  const messageRows = [...roomMessageRows, ...globalMessageRows];
  if (messageRows.length > 0) {
    await db.insert(chatMessage).values(messageRows);
  }
  return messageRows.length;
}

export async function seedDemoChat(input: DemoChatInput) {
  const insertedRooms = await insertDemoRooms(input);
  const messageCount =
    input.chatAuthors.length > 0 ? await insertDemoMessages(input, insertedRooms) : 0;
  return { roomCount: insertedRooms.length, messageCount };
}

type DemoRelationsInput = {
  db: DrizzleDb;
  rng: () => number;
  adminUser: { id: string };
  players: readonly ChatAuthor[];
  log: (msg: string) => void;
};

export async function seedDemoRelations({ db, rng, adminUser, players, log }: DemoRelationsInput) {
  const blockedIndex = Math.floor(rng() * players.length);
  const offset = 1 + Math.floor(rng() * (players.length - 1));
  const ignoredIndex = (blockedIndex + offset) % players.length;
  const blocked = players[blockedIndex];
  const ignored = players[ignoredIndex];
  if (blocked && ignored) {
    await db.insert(chatUserBlock).values({ blockerId: adminUser.id, blockedId: blocked.id });
    await db.insert(chatUserIgnore).values({ ignorerId: adminUser.id, ignoredId: ignored.id });
    log(`Admin blocked ${blocked.displayName} and ignored ${ignored.displayName}.`);
  }
}
