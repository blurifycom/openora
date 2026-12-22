import { eq } from 'drizzle-orm';
import type { LoginEnforcementPort, User } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { user } from '../../schema/index.js';
import type { PlayEligibilityPublisher } from '../eligibility/play-eligibility-publisher.js';
import { revokeAllSessionsIn } from '../session/revoke-all-sessions.js';
import type { SessionDeps } from '../session/session.types.js';

type LoginEnforcementServiceDeps = {
  sessions: SessionDeps;
  playEligibility: PlayEligibilityPublisher;
};

async function block(
  deps: LoginEnforcementServiceDeps,
  userId: User['id'],
  opts: { until: Date | null },
  tx: unknown,
): Promise<void> {
  await write(deps, tx as DrizzleTx, userId, { rgBlocked: true, rgBlockedUntil: opts.until });
  await revokeAllSessionsIn(deps.sessions, tx as DrizzleTx, userId);
}

async function unblock(
  deps: LoginEnforcementServiceDeps,
  userId: User['id'],
  tx: unknown,
): Promise<void> {
  await write(deps, tx as DrizzleTx, userId, { rgBlocked: false, rgBlockedUntil: null });
}

async function write(
  deps: LoginEnforcementServiceDeps,
  tx: DrizzleTx,
  userId: User['id'],
  set: { rgBlocked: boolean; rgBlockedUntil: Date | null },
): Promise<void> {
  await tx.update(user).set(set).where(eq(user.id, userId));
  await deps.playEligibility.publish(tx, userId);
}

export function createLoginEnforcementService(deps: LoginEnforcementServiceDeps) {
  return {
    block: (userId: User['id'], opts: { until: Date | null }, tx: unknown) =>
      block(deps, userId, opts, tx),
    unblock: (userId: User['id'], tx: unknown) => unblock(deps, userId, tx),
  } satisfies LoginEnforcementPort;
}

export type LoginEnforcementService = ReturnType<typeof createLoginEnforcementService>;
