import { eq } from 'drizzle-orm';
import type {
  WalletReader,
  ExchangeRateReader,
  AuditWritePort,
  UserCommands,
  RateLimiterAdapter,
  RateLimitKey,
  ProfileUpdatePolicy,
  User,
} from '@openora/core/contracts';
import { DrizzleService } from '@openora/core/server';
import { fetchIdentityByUserId, toPlayer } from '../../shared/player-mapper.js';
import { player } from '../schema/index.js';
import { ProfileUserNotFoundError } from './profile.errors.js';

export type ProfileDeps = {
  drizzle: DrizzleService;
  walletReader: WalletReader;
  exchangeRateReader: ExchangeRateReader;
  audit: AuditWritePort;
  userCommands: UserCommands;
  limiter: RateLimiterAdapter<RateLimitKey>;
  supportedDisplayCurrencies: readonly string[];
  minPlayerAge: number;
  updatePolicy: ProfileUpdatePolicy | null;
  reservedUsernames?: readonly string[];
};

export async function ensureProfileRow(deps: ProfileDeps, userId: User['id']) {
  const identity = await fetchIdentityByUserId(deps.drizzle.db, userId);
  if (!identity) {
    throw new ProfileUserNotFoundError(userId);
  }

  const [existing] = await deps.drizzle.db.select().from(player).where(eq(player.userId, userId));
  if (existing) {
    return { row: existing, identity };
  }

  const [created] = await deps.drizzle.db
    .insert(player)
    .values({ userId })
    .onConflictDoUpdate({ target: player.userId, set: { userId } })
    .returning();
  return { row: created, identity };
}

export async function getMyProfile(deps: ProfileDeps, userId: User['id']) {
  const { row, identity } = await ensureProfileRow(deps, userId);
  return toPlayer(row, identity.email, identity.username);
}
