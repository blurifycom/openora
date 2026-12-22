import { and, eq } from 'drizzle-orm';
import type { User, ClientMeta } from '@openora/core/contracts';
import { withAdvisoryXactLock, findOneOrThrow } from '@openora/core/server';
import type { LiftSelfExclusionInput, RgExclusion } from '../../contract/index.js';
import { rgExclusion } from '../../schema/index.js';
import type { RgDeps } from '../rg-limit/deps.js';
import { notifyRgPlayer } from '../shared/notify-rg-player.js';
import { exclusionLockKey } from './exclusion-lock-key.js';
import {
  ExclusionNotFoundError,
  PermanentExclusionLiftError,
  ExclusionPeriodNotElapsedError,
} from './rg-exclusion.errors.js';
import { syncExclusionEnforcement } from './sync-exclusion-enforcement.js';
import { reactivatableAt, toExclusionDto } from './to-exclusion-dto.js';

export async function liftSelfExclusion(
  deps: RgDeps,
  {
    userId,
    input,
    actorId,
    meta,
  }: { userId: User['id']; input: LiftSelfExclusionInput; actorId: User['id']; meta?: ClientMeta },
): Promise<RgExclusion> {
  const now = new Date();
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);
  const row = await deps.drizzle.db.transaction((tx) =>
    withAdvisoryXactLock(tx, exclusionLockKey(userId), async () => {
      const [existing] = await tx
        .select()
        .from(rgExclusion)
        .where(
          and(
            eq(rgExclusion.userId, userId),
            eq(rgExclusion.kind, 'self_exclusion'),
            eq(rgExclusion.status, 'active'),
          ),
        )
        .limit(1);
      if (!existing) {
        throw new ExclusionNotFoundError(userId);
      }
      if (existing.isPermanent || existing.expiresAt === null) {
        throw new PermanentExclusionLiftError();
      }
      const liftableAt = reactivatableAt(
        existing.expiresAt,
        deps.selfExclusionReactivationDelayHours,
      );
      if (!(now >= liftableAt)) {
        throw new ExclusionPeriodNotElapsedError();
      }
      const r = findOneOrThrow(
        await tx
          .update(rgExclusion)
          .set({ status: 'lifted', liftedAt: now, liftedReason: input.reason, liftedBy: actorId })
          .where(and(eq(rgExclusion.id, existing.id), eq(rgExclusion.status, 'active')))
          .returning(),
        new ExclusionNotFoundError(existing.id),
      );
      await syncExclusionEnforcement(deps, userId, tx);
      await deps.events.emitInTransaction(tx, 'rg.self_exclusion.lifted', {
        userId,
        playerId,
        actorId,
        exclusionId: r.id,
        kind: 'self_exclusion',
        reason: input.reason,
        ip: meta?.ip ?? null,
        userAgent: meta?.userAgent ?? null,
      });
      return r;
    }),
  );
  await notifyRgPlayer(
    deps,
    userId,
    { key: 'rgSelfExclusionLifted', data: { initiatedBy: 'admin' } },
    row.id,
  );
  return toExclusionDto(row, deps.selfExclusionReactivationDelayHours);
}
