import { sql, eq } from 'drizzle-orm';
import {
  type PlayEligibilityProjectionPort,
  type User,
  playRefusalOf,
} from '@openora/core/contracts';
import { player } from '@openora/core/pam/schema/profile';
import { DrizzleService, type EventBus, type DrizzleTx } from '@openora/core/server';
import { user } from '../../schema/index.js';
import { snapshotOf, snapshotState } from './snapshot-of.js';

type PlayEligibilityPublisherDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  projection: () => PlayEligibilityProjectionPort | undefined;
};

async function publish(
  deps: PlayEligibilityPublisherDeps,
  tx: DrizzleTx,
  userId: User['id'],
): Promise<void> {
  const [account] = await tx
    .update(user)
    .set({ playEligibilityVersion: sql`${user.playEligibilityVersion} + 1` })
    .where(eq(user.id, userId))
    .returning({
      rgBlocked: user.rgBlocked,
      rgBlockedUntil: user.rgBlockedUntil,
      isActive: user.isActive,
      banned: user.banned,
      banExpires: user.banExpires,
      version: user.playEligibilityVersion,
    });
  if (!account) {
    return;
  }
  const [profile] = await tx
    .select({ status: player.status })
    .from(player)
    .where(eq(player.userId, userId))
    .limit(1);
  const snapshot = snapshotOf(userId, { ...account, status: profile?.status ?? null });
  const projection = deps.projection();
  if (projection && (!projection.remote || playRefusalOf(snapshotState(snapshot)) !== null)) {
    await projection.write(snapshot, tx);
  }
  await deps.events.emitInTransaction(tx, 'identity.play_eligibility.changed', snapshot);
}

function sync(deps: PlayEligibilityPublisherDeps, userId: User['id']): Promise<void> {
  return deps.drizzle.db.transaction((tx) => publish(deps, tx, userId));
}

export function createPlayEligibilityPublisher(deps: PlayEligibilityPublisherDeps) {
  return {
    publish: (tx: DrizzleTx, userId: User['id']) => publish(deps, tx, userId),
    sync: (userId: User['id']) => sync(deps, userId),
  };
}

export type PlayEligibilityPublisher = ReturnType<typeof createPlayEligibilityPublisher>;
