import type { User, RgInitiator, ClientMeta } from '@openora/core/contracts';
import { withAdvisoryXactLock, findOneOrThrow } from '@openora/core/server';
import type { ActivateSelfExclusionInput, RgExclusion } from '../../contract/index.js';
import { rgExclusion } from '../../schema/index.js';
import type { RgDeps } from '../rg-limit/deps.js';
import { addMonths } from '../shared/add-months.js';
import { notifyRgPlayer } from '../shared/notify-rg-player.js';
import { assertNoActiveExclusion } from './assert-no-active-exclusion.js';
import { exclusionLockKey } from './exclusion-lock-key.js';
import { ExclusionNotFoundError } from './rg-exclusion.errors.js';
import { syncExclusionEnforcement } from './sync-exclusion-enforcement.js';
import { toExclusionDto } from './to-exclusion-dto.js';

export async function activateSelfExclusion(
  deps: RgDeps,
  {
    userId,
    input,
    actorId,
    initiatedBy,
    meta,
  }: {
    userId: User['id'];
    input: ActivateSelfExclusionInput;
    actorId: User['id'];
    initiatedBy: RgInitiator;
    meta?: ClientMeta;
  },
): Promise<RgExclusion> {
  const now = new Date();
  const expiresAt =
    input.isPermanent || input.durationMonths === undefined
      ? null
      : addMonths(now, input.durationMonths);
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);
  const row = await deps.drizzle.db.transaction((tx) =>
    withAdvisoryXactLock(tx, exclusionLockKey(userId), async () => {
      await assertNoActiveExclusion(tx, userId, 'self_exclusion');
      const r = findOneOrThrow(
        await tx
          .insert(rgExclusion)
          .values({
            userId,
            kind: 'self_exclusion',
            status: 'active',
            reason: input.reason,
            isPermanent: input.isPermanent,
            startsAt: now,
            expiresAt,
            createdBy: actorId,
          })
          .returning(),
        new ExclusionNotFoundError(userId),
      );
      await syncExclusionEnforcement(deps, userId, tx);
      await deps.events.emitInTransaction(tx, 'rg.self_exclusion.activated', {
        userId,
        playerId,
        actorId,
        exclusionId: r.id,
        isPermanent: input.isPermanent,
        durationMonths: input.isPermanent ? null : (input.durationMonths ?? null),
        expiresAt: expiresAt ? expiresAt.toISOString() : null,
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
      key: 'rgSelfExclusionActivated',
      data: {
        expiresAt: expiresAt ? expiresAt.toISOString() : null,
        isPermanent: input.isPermanent,
        initiatedBy,
      },
    },
    row.id,
  );
  return toExclusionDto(row, deps.selfExclusionReactivationDelayHours);
}
