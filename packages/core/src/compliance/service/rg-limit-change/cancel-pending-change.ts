import { limitSlotKey } from '@openora/core/contracts';
import type { User, ClientMeta } from '@openora/core/contracts';
import { withAdvisoryXactLock } from '@openora/core/server';
import type { LimitView } from '../../contract/index.js';
import { userLimit } from '../../schema/index.js';
import type { LimitRow } from '../rg-limit/rg-limit.types.js';
import { NO_PENDING_CHANGE } from '../rg-limit/write-limit-row.js';
import type { RgSelfDeps } from '../rg-self-service/deps.js';
import { ownedLimit, rereadLimit, pinnedToLimit } from '../rg-self-service/owned-limit.js';
import { toLimitView } from '../rg-self-service/to-limit-view.js';
import { actedPayload } from './acted-payload.js';
import { publishMyLimits } from './publish-my-limits.js';

export async function cancelPendingChange(
  deps: RgSelfDeps,
  limitId: LimitRow['id'],
  userId: User['id'],
  meta?: ClientMeta,
): Promise<LimitView> {
  const target = await ownedLimit(deps, limitId, userId);
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);
  const row = await deps.drizzle.db.transaction((tx) =>
    withAdvisoryXactLock(tx, limitSlotKey(userId, target.type, target.period), async () => {
      const current = await rereadLimit(tx, limitId, userId);
      if (current.pendingKind === null) {
        return current;
      }
      const [cleared] = await tx
        .update(userLimit)
        .set(NO_PENDING_CHANGE)
        .where(pinnedToLimit(current))
        .returning();
      if (!cleared) {
        return current;
      }
      await deps.events.emitInTransaction(
        tx,
        'rg.limit.change_cancelled',
        actedPayload(userId, playerId, current, meta),
      );
      await publishMyLimits(deps, tx, userId);
      return cleared;
    }),
  );
  return toLimitView(deps, userId, row);
}
