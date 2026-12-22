import { DrizzleService, type DrizzleDb } from '@openora/core/server';
import type {
  KycStatus,
  KycStatusTransition,
  KycStatusWriter,
  KycStatusSource,
  Player,
} from '@openora/core/contracts';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { player } from '@openora/core/pam/schema/profile';
import { PlayerNotFoundError } from './player-management.errors.js';

type ConditionalUpdateRow = { previous_status: KycStatus; player_id: string };

type PlayerKycStatusWriterDeps = {
  drizzle: DrizzleService;
};

async function setStatus(
  deps: PlayerKycStatusWriterDeps,
  userId: Player['userId'],
  status: KycStatus,
  opts: { actorId: Player['userId'] | null; reason?: string; source: KycStatusSource },
  tx?: unknown,
): Promise<KycStatusTransition | null> {
  const db = (tx as DrizzleDb | undefined) ?? deps.drizzle.db;

  const { rows } = await db.execute<ConditionalUpdateRow>(sql`
      UPDATE player
      SET kyc_status = ${status}
      FROM (SELECT kyc_status FROM player WHERE user_id = ${userId} FOR UPDATE) AS prev
      WHERE player.user_id = ${userId} AND prev.kyc_status <> ${status}
      RETURNING prev.kyc_status AS previous_status, player.id AS player_id
    `);
  const changed = rows[0];

  if (!changed) {
    const [existing] = await db
      .select({ id: player.id })
      .from(player)
      .where(eq(player.userId, userId));
    if (!existing) {
      throw new PlayerNotFoundError(userId);
    }
    return null;
  }

  return { playerId: changed.player_id, previousStatus: changed.previous_status };
}

async function fillDateOfBirth(
  deps: PlayerKycStatusWriterDeps,
  userId: Player['userId'],
  dateOfBirth: NonNullable<Player['dateOfBirth']>,
  tx?: unknown,
): Promise<Player['id'] | null> {
  const db = (tx as DrizzleDb | undefined) ?? deps.drizzle.db;
  const [filled] = await db
    .update(player)
    .set({ dateOfBirth })
    .where(and(eq(player.userId, userId), isNull(player.dateOfBirth)))
    .returning({ id: player.id });
  return filled?.id ?? null;
}

export function createPlayerKycStatusWriter(deps: PlayerKycStatusWriterDeps) {
  return {
    setStatus: (
      userId: Player['userId'],
      status: KycStatus,
      opts: { actorId: Player['userId'] | null; reason?: string; source: KycStatusSource },
      tx?: unknown,
    ) => setStatus(deps, userId, status, opts, tx),
    fillDateOfBirth: (
      userId: Player['userId'],
      dateOfBirth: NonNullable<Player['dateOfBirth']>,
      tx?: unknown,
    ) => fillDateOfBirth(deps, userId, dateOfBirth, tx),
  } satisfies KycStatusWriter;
}

export type PlayerKycStatusWriter = ReturnType<typeof createPlayerKycStatusWriter>;
