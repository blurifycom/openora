import type { DrizzleDb } from '@openora/core/server';
import { sql } from 'drizzle-orm';
import { player } from '@openora/core/pam/schema/profile';
import { wallet, walletBalance, walletTransaction } from '@openora/core/wallet/schema';
import {
  game,
  gameCategory,
  gameCategoryGame,
  gameProvider,
  gameRound,
} from '@openora/core/casino/schema/gaming';
import {
  chatRoom,
  chatMessage,
  chatUserBlock,
  chatUserIgnore,
} from '@openora/core/engagement/schema/chat';
import { seedDemoChat, seedDemoRelations } from './seed-demo/chat.js';
import { GAMES } from './seed-demo/fixtures.js';
import { seedDemoGames } from './seed-demo/games.js';
import { seedDemoPlayers } from './seed-demo/players.js';
import { makeRng } from './seed-demo/random.js';
import { seedDemoStaff, type SeedAuth } from './seed-demo/users.js';

export type { SeedAuth } from './seed-demo/users.js';

export type SeedOptions = {
  db: DrizzleDb;
  auth: SeedAuth;
  admin?: { email: string; password: string; name: string };
  password?: string;
  playerCount?: number;
  windowDays?: number;
  log?: (msg: string) => void;
};

export type SeedResult = {
  adminEmail: string;
  adminPassword: string;
  playerPassword: string;
  users: number;
  players: number;
  games: number;
  transactions: number;
  rooms: number;
};

async function clearDemoContent(db: DrizzleDb) {
  await db.delete(chatUserBlock);
  await db.delete(chatUserIgnore);
  await db.delete(chatMessage);
  await db.delete(chatRoom);
  await db.execute(sql`TRUNCATE ${walletTransaction}, ${gameRound}`);
  await db.delete(walletBalance);
  await db.delete(wallet);
  await db.delete(player);
  await db.delete(gameCategoryGame);
  await db.delete(game);
  await db.delete(gameProvider);
  await db.delete(gameCategory);
}

export async function seedDemoData(options: SeedOptions): Promise<SeedResult> {
  const { db, auth, playerCount = 36, windowDays = 90, log = () => {} } = options;
  const admin = options.admin ?? {
    email: 'admin@oss.dev',
    password: 'password1234',
    name: 'Platform Admin',
  };
  const playerPassword = options.password ?? 'password1234';
  const rng = makeRng(0x5eed);

  log('Clearing existing demo content (player, wallet, transaction, game, chat)...');
  await clearDemoContent(db);

  const { adminUser, userCount } = await seedDemoStaff({ db, auth, admin, log });

  await seedDemoGames(db);
  log(`Created ${GAMES.length} games.`);

  const now = Date.now();
  const { players, txCount } = await seedDemoPlayers({
    db,
    auth,
    rng,
    now,
    password: playerPassword,
    playerCount,
    windowDays,
  });
  log(`Created ${playerCount} players with wallets and ${txCount} transactions.`);

  const chatAuthors =
    players.length > 0 ? players : adminUser ? [{ id: adminUser.id, displayName: admin.name }] : [];

  let roomCount = 0;
  if (adminUser) {
    const chat = await seedDemoChat({ db, rng, now, adminUser, chatAuthors });
    roomCount = chat.roomCount;
    log(`Created ${roomCount} chat rooms and ${chat.messageCount} chat messages.`);
  }

  if (adminUser && players.length >= 2) {
    await seedDemoRelations({ db, rng, adminUser, players, log });
  }

  return {
    adminEmail: admin.email,
    adminPassword: admin.password,
    playerPassword,
    users: userCount + players.length,
    players: playerCount,
    games: GAMES.length,
    transactions: txCount,
    rooms: roomCount,
  };
}
