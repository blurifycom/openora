import { limitSlotKey } from '@openora/core/contracts';
import type { User, ClientMeta } from '@openora/core/contracts';
import { withAdvisoryXactLock } from '@openora/core/server';
import type { LimitView } from '../../contract/index.js';
import type { UserLimit } from '../../schema/index.js';
import type { RgSelfDeps } from '../rg-self-service/deps.js';
import { ownedLimit, rereadLimit } from '../rg-self-service/owned-limit.js';
import { toLimitView } from '../rg-self-service/to-limit-view.js';
import { parkLimitChange, emitLimitChangeRequested } from './park-limit-change.js';
import { publishMyLimits } from './publish-my-limits.js';

export async function requestLimitRemoval(
  deps: RgSelfDeps,
  limitId: UserLimit['id'],
  userId: User['id'],
  meta?: ClientMeta,
): Promise<LimitView> {
  const target = await ownedLimit(deps, limitId, userId);
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);
  const row = await deps.drizzle.db.transaction((tx) =>
    withAdvisoryXactLock(tx, limitSlotKey(userId, target.type, target.period), async () => {
      const current = await rereadLimit(tx, limitId, userId);
      const parked = await parkLimitChange(deps, tx, {
        existing: current,
        kind: 'removal',
        target: {
          amount: null,
          minutes: null,
          currency: null,
        },
      });
      await emitLimitChangeRequested(deps, tx, {
        userId,
        playerId,
        previous: current,
        row: parked,
        meta,
      });
      await publishMyLimits(deps, tx, userId);
      return parked;
    }),
  );
  return toLimitView(deps, userId, row);
}
