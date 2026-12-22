import { and, eq, lte } from 'drizzle-orm';
import { type User, type RgInitiator, type ClientMeta, HOUR_MS } from '@openora/core/contracts';
import { withAdvisoryXactLock, findOneOrThrow } from '@openora/core/server';
import type { ActivateCoolingOffInput, RgExclusion } from '../../contract/index.js';
import { rgExclusion } from '../../schema/index.js';
import type { RgDeps } from '../rg-limit/deps.js';
import type { DrizzleTx } from '@openora/core/server';
import { notifyRgPlayer } from '../shared/notify-rg-player.js';
import { assertNoActiveExclusion } from './assert-no-active-exclusion.js';
import { exclusionLockKey } from './exclusion-lock-key.js';
import { ExclusionNotFoundError } from './rg-exclusion.errors.js';
import { syncExclusionEnforcement } from './sync-exclusion-enforcement.js';
import { toExclusionDto } from './to-exclusion-dto.js';

export async function activateCoolingOff(
  deps: RgDeps,
  {
    userId,
    input,
    actorId,
    initiatedBy,
    meta,
  }: {
    userId: User['id'];
    input: ActivateCoolingOffInput;
    actorId: User['id'];
    initiatedBy: RgInitiator;
    meta?: ClientMeta;
  },
): Promise<RgExclusion> {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + input.durationHours * HOUR_MS);
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);
  const row = await deps.drizzle.db.transaction((tx) =>
    withAdvisoryXactLock(tx, exclusionLockKey(userId), async () => {
      await assertNoActiveExclusion(tx, userId, 'cooling_off');
      const lapsedRows = await expireLapsedCoolingOff(userId, tx, now);
      const r = findOneOrThrow(
        await tx
          .insert(rgExclusion)
          .values({
            userId,
            kind: 'cooling_off',
            status: 'active',
            reason: input.reason,
            isPermanent: false,
            startsAt: now,
            expiresAt,
            createdBy: actorId,
          })
          .returning(),
        new ExclusionNotFoundError(userId),
      );
      await syncExclusionEnforcement(deps, userId, tx);
      for (const lapsedRow of lapsedRows) {
        await deps.events.emitInTransaction(tx, 'rg.cooling_off.expired', {
          userId,
          playerId,
          exclusionId: lapsedRow.id,
          expiresAt: (lapsedRow.expiresAt ?? now).toISOString(),
        });
      }
      await deps.events.emitInTransaction(tx, 'rg.cooling_off.activated', {
        userId,
        playerId,
        actorId,
        exclusionId: r.id,
        expiresAt: expiresAt.toISOString(),
        reason: input.reason,
        initiatedBy,
        ip: meta?.ip ?? null,
        userAgent: meta?.userAgent ?? null,
      });
      return r;
    }),
  );
  await notifyRgPlayer(
    deps,
    userId,
    {
      key: 'rgCoolingOffActivated',
      data: { expiresAt: expiresAt.toISOString(), initiatedBy },
    },
    row.id,
  );
  return toExclusionDto(row, deps.selfExclusionReactivationDelayHours);
}

function expireLapsedCoolingOff(userId: User['id'], tx: DrizzleTx, now: Date) {
  return tx
    .update(rgExclusion)
    .set({ status: 'expired' })
    .where(
      and(
        eq(rgExclusion.userId, userId),
        eq(rgExclusion.kind, 'cooling_off'),
        eq(rgExclusion.status, 'active'),
        lte(rgExclusion.expiresAt, now),
      ),
    )
    .returning({
      id: rgExclusion.id,
      userId: rgExclusion.userId,
      expiresAt: rgExclusion.expiresAt,
    });
}
