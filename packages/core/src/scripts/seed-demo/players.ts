import { findOneOrThrow, type DrizzleDb } from '@openora/core/server';
import { player } from '@openora/core/pam/schema/profile';
import { wallet, walletBalance, walletTransaction } from '@openora/core/wallet/schema';
import {
  FIRST_NAMES,
  KYC_WEIGHTS,
  LAST_NAMES,
  LOCALES,
  PHONE_NUMBERS,
  STATUS_WEIGHTS,
} from './fixtures.js';
import { pick, round2, weighted } from './random.js';
import { ensureUser, type SeedAuth } from './users.js';

const dayMs = 86_400_000;

type DemoClock = { rng: () => number; now: number };

type DemoPlayersInput = DemoClock & {
  db: DrizzleDb;
  auth: SeedAuth;
  password: string;
  playerCount: number;
  windowDays: number;
};

type DemoOwner = {
  userId: string;
  currency: string;
  roll: ReturnType<typeof rollDemoPlayer>;
};

function rollDemoPlayer({ rng, now, windowDays }: DemoPlayersInput, i: number) {
  const first = pick(rng, FIRST_NAMES);
  const last = pick(rng, LAST_NAMES);
  const displayName = `${first} ${last}`;
  const email = `player.${i + 1}@demo.igaming.dev`;
  const [country] = pick(rng, LOCALES);
  const status = weighted(rng, STATUS_WEIGHTS);
  const kycStatus = weighted(rng, KYC_WEIGHTS);
  const level = 1 + Math.floor(rng() * 10);
  const daysAgo = Math.floor(rng() * rng() * windowDays);
  const createdAt = new Date(now - daysAgo * dayMs);
  const isActive = status !== 'suspended' && status !== 'closed';
  const phoneNumber = PHONE_NUMBERS[i % PHONE_NUMBERS.length] ?? null;
  const phoneVerified = phoneNumber !== null && rng() > 0.25;
  const phoneVerifiedAt = phoneVerified
    ? new Date(createdAt.getTime() + Math.floor(rng() * 7) * dayMs)
    : null;
  return {
    first,
    last,
    displayName,
    email,
    country,
    status,
    kycStatus,
    level,
    createdAt,
    isActive,
    phoneNumber,
    phoneVerified,
    phoneVerifiedAt,
  };
}

async function insertDemoProfile(db: DrizzleDb, { rng, now }: DemoClock, owner: DemoOwner) {
  const { userId, currency, roll } = owner;
  const { first, last, country, status, kycStatus, level, createdAt, phoneNumber } = roll;
  const totalDeposits = round2(rng() * 8000 + (level - 1) * 400);
  const totalWagered = round2(totalDeposits * (1.5 + rng() * 4));
  const lastSeenAt =
    status === 'active'
      ? new Date(now - Math.floor(rng() * 7) * dayMs)
      : status === 'dormant'
        ? new Date(now - (30 + Math.floor(rng() * 60)) * dayMs)
        : null;

  const dateOfBirth = new Date(now - (21 + Math.floor(rng() * 45)) * 365.25 * dayMs)
    .toISOString()
    .slice(0, 10);

  await db.insert(player).values({
    userId,
    firstName: first,
    lastName: last,
    dateOfBirth,
    phone: phoneNumber,
    country,
    currency,
    status,
    kycStatus,
    level,
    totalWagered: String(totalWagered),
    totalDeposits: String(totalDeposits),
    lastSeenAt,
    createdAt,
  });
}

async function insertDemoWallet(db: DrizzleDb, { rng, now }: DemoClock, owner: DemoOwner) {
  const { userId, currency, roll } = owner;
  const { createdAt, kycStatus } = roll;
  const walletRow = findOneOrThrow(
    await db.insert(wallet).values({ userId, currency }).returning(),
    new Error('seed: expected the wallet insert to return a row'),
  );
  await db
    .insert(walletBalance)
    .values({ walletId: walletRow.id, currency, amount: String(round2(rng() * 1500)) });

  const deposits = 1 + Math.floor(rng() * 4);
  let depositSum = 0;
  const txRows: (typeof walletTransaction.$inferInsert)[] = [];
  for (let d = 0; d < deposits; d++) {
    const amount = round2(20 + rng() * 600);
    depositSum += amount;
    txRows.push({
      walletId: walletRow.id,
      type: 'deposit',
      amount: String(amount),
      currency,
      status: 'completed',
      createdAt: new Date(createdAt.getTime() + (d + 1) * dayMs),
    });
  }
  if (kycStatus === 'approved' && rng() > 0.5) {
    txRows.push({
      walletId: walletRow.id,
      type: 'withdrawal',
      amount: String(round2(depositSum * (0.2 + rng() * 0.3))),
      currency,
      status: 'completed',
      createdAt: new Date(now - Math.floor(rng() * 14) * dayMs),
    });
  }
  if (txRows.length > 0) {
    await db.insert(walletTransaction).values(txRows);
  }
  return txRows.length;
}

export async function seedDemoPlayers(input: DemoPlayersInput) {
  const { db, auth, password, playerCount } = input;
  let txCount = 0;
  const players: { id: string; displayName: string; role: string; currency: string }[] = [];

  for (let i = 0; i < playerCount; i++) {
    const roll = rollDemoPlayer(input, i);
    const { email, displayName, isActive, createdAt } = roll;
    const { phoneNumber, phoneVerified, phoneVerifiedAt } = roll;

    const playerUser = await ensureUser(db, auth, {
      email,
      password,
      name: displayName,
      role: 'player',
      isActive,
      createdAt,
      phoneNumber,
      phoneVerified,
      phoneVerifiedAt,
    });
    if (!playerUser) {
      continue;
    }
    const currency =
      playerUser.role === 'admin' || players.some((p) => p.currency === 'EUR') ? 'USD' : 'EUR';
    players.push({ id: playerUser.id, displayName, role: playerUser.role, currency });

    const owner = { userId: playerUser.id, currency, roll };
    await insertDemoProfile(db, input, owner);
    txCount += await insertDemoWallet(db, input, owner);
  }

  return { players, txCount };
}
