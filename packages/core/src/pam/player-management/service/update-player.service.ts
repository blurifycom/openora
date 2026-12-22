import { eq } from 'drizzle-orm';
import type { AuditWritePort, PlayerStatus, Player, User } from '@openora/core/contracts';
import { user } from '@openora/core/pam/schema/identity';
import { player } from '@openora/core/pam/schema/profile';
import { findOneOrThrow, type DrizzleTx } from '@openora/core/server';
import { type PlayerDeps, getPlayer } from './list-players.service.js';
import { PlayerNotFoundError } from './player-management.errors.js';

const BLOCKING_PLAYER_STATUSES = new Set<PlayerStatus>(['suspended', 'closed']);

type AuditedPlayerDeps = PlayerDeps & { audit: AuditWritePort };

export async function updatePlayer(
  deps: AuditedPlayerDeps,
  playerId: Player['id'],
  data: { username?: string; status?: PlayerStatus; level?: number },
  actorId: User['id'],
) {
  const patch: Partial<typeof player.$inferInsert> = {};
  if (data.status !== undefined) {
    patch.status = data.status;
  }
  if (data.level !== undefined) {
    patch.level = data.level;
  }

  const before = await deps.drizzle.db.transaction(async (trx) => {
    const locked = findOneOrThrow(
      await trx.select().from(player).where(eq(player.id, playerId)).for('update'),
      new PlayerNotFoundError(playerId),
    );
    const { username } = findOneOrThrow(
      await trx.select({ username: user.username }).from(user).where(eq(user.id, locked.userId)),
      new PlayerNotFoundError(playerId),
    );
    if (data.username !== undefined) {
      await deps.userCommands.setUsername(locked.userId, data.username, trx);
    }
    if (Object.keys(patch).length > 0) {
      await trx.update(player).set(patch).where(eq(player.id, playerId));
    }
    if (data.level !== undefined && data.level !== locked.level) {
      await deps.events.emitInTransaction(trx, 'player.level.changed', {
        userId: locked.userId,
        playerId,
        previousLevel: locked.level,
        newLevel: data.level,
        actorId,
      });
    }
    if (data.status !== undefined && data.status !== locked.status) {
      await emitStatusTransition(deps, trx, {
        playerId,
        userId: locked.userId,
        actorId,
        previousStatus: locked.status,
        newStatus: data.status,
      });
      await deps.userCommands.publishPlayEligibility(locked.userId, trx);
    }
    await deps.audit.recordInTransaction(trx, {
      actorId,
      actorType: 'admin',
      action: 'admin.player.updated',
      resourceType: 'player',
      resourceId: playerId,
      before: { username, status: locked.status, level: locked.level },
      after: {
        username: data.username ?? username,
        status: data.status ?? locked.status,
        level: data.level ?? locked.level,
      },
    });
    return locked;
  });

  if (
    data.status !== undefined &&
    data.status !== before.status &&
    BLOCKING_PLAYER_STATUSES.has(data.status)
  ) {
    await deps.sessionCommands.revokeAll(before.userId, actorId);
  }

  return getPlayer(deps, playerId);
}

export async function suspendBySystem(deps: PlayerDeps, userId: User['id']): Promise<void> {
  await deps.drizzle.db.transaction(async (trx) => {
    const [locked] = await trx.select().from(player).where(eq(player.userId, userId)).for('update');
    if (!locked) {
      throw new PlayerNotFoundError(userId);
    }
    if (locked.status === 'self_excluded' || BLOCKING_PLAYER_STATUSES.has(locked.status)) {
      return;
    }
    await trx.update(player).set({ status: 'suspended' }).where(eq(player.id, locked.id));
    await deps.events.emitInTransaction(trx, 'player.status.changed', {
      playerId: locked.id,
      userId,
      actorId: null,
      previousStatus: locked.status,
      newStatus: 'suspended',
    });
    await deps.userCommands.publishPlayEligibility(userId, trx);
  });
  await deps.sessionCommands.revokeAll(userId);
}

async function emitStatusTransition(
  deps: PlayerDeps,
  trx: DrizzleTx,
  transition: {
    playerId: Player['id'];
    userId: User['id'];
    actorId: User['id'];
    previousStatus: PlayerStatus;
    newStatus: PlayerStatus;
  },
): Promise<void> {
  const { playerId, userId, actorId, previousStatus, newStatus } = transition;
  if (newStatus === 'closed') {
    await deps.events.emitInTransaction(trx, 'player.account.closed', {
      playerId,
      userId,
      actorId,
    });
  }
  if (previousStatus === 'closed') {
    await deps.events.emitInTransaction(trx, 'player.account.reopened', {
      playerId,
      userId,
      actorId,
    });
  }
  await deps.events.emitInTransaction(trx, 'player.status.changed', transition);
}

export async function removePlayer(
  deps: AuditedPlayerDeps,
  playerId: Player['id'],
  actorId: User['id'],
) {
  const before = await deps.drizzle.db.transaction(async (trx) => {
    const locked = findOneOrThrow(
      await trx.select().from(player).where(eq(player.id, playerId)).for('update'),
      new PlayerNotFoundError(playerId),
    );
    await trx.update(player).set({ status: 'closed' }).where(eq(player.id, playerId));
    if (locked.status !== 'closed') {
      await emitStatusTransition(deps, trx, {
        playerId,
        userId: locked.userId,
        actorId,
        previousStatus: locked.status,
        newStatus: 'closed',
      });
      await deps.userCommands.publishPlayEligibility(locked.userId, trx);
    }
    await deps.audit.recordInTransaction(trx, {
      actorId,
      actorType: 'admin',
      action: 'admin.player.removed',
      resourceType: 'player',
      resourceId: playerId,
      before: { status: locked.status },
      after: { status: 'closed' },
    });
    return locked;
  });
  await deps.sessionCommands.revokeAll(before.userId, actorId);
  return { success: true };
}
