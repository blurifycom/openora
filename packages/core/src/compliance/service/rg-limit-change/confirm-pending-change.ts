import { limitSlotKey } from '@openora/core/contracts';
import type { User, ClientMeta } from '@openora/core/contracts';
import { withAdvisoryXactLock, findOneOrThrow } from '@openora/core/server';
import type { LimitView } from '../../contract/index.js';
import { userLimit } from '../../schema/index.js';
import { pendingChangeStatus } from './pending-change-status.js';
import { requireLimitCurrency } from '../rg-limit/require-limit-currency.js';
import { UnpriceableLimitCurrencyError } from '../rg-limit/rg-limit.errors.js';
import type { LimitRow } from '../rg-limit/rg-limit.types.js';
import { isLimitCurrencyPriceable, notifyLimitUpdated } from '../rg-limit/set-player-limit.js';
import { toWireCurrency } from '../rg-limit/to-limit-dto.js';
import { NO_PENDING_CHANGE } from '../rg-limit/write-limit-row.js';
import { evaluateUser } from '../rg-monitoring/evaluate-user.js';
import type { RgSelfDeps } from '../rg-self-service/deps.js';
import { ownedLimit, rereadLimit, pinnedToLimit } from '../rg-self-service/owned-limit.js';
import { toLimitView } from '../rg-self-service/to-limit-view.js';
import { lapsedPayload, actedPayload } from './acted-payload.js';
import { publishMyLimits } from './publish-my-limits.js';
import {
  NoPendingLimitChangeError,
  CooldownNotElapsedError,
  LimitChangeExpiredError,
} from './rg-limit-change.errors.js';

export async function confirmPendingChange(
  deps: RgSelfDeps,
  limitId: LimitRow['id'],
  userId: User['id'],
  meta?: ClientMeta,
): Promise<LimitView | null> {
  const target = await ownedLimit(deps, limitId, userId);
  const isPriceable = await isLimitCurrencyPriceable(
    deps.rg,
    toWireCurrency(target.type, target.pendingCurrency ?? target.currency),
  );
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);

  const outcome = await deps.drizzle.db.transaction((tx) =>
    withAdvisoryXactLock(tx, limitSlotKey(userId, target.type, target.period), async () => {
      const reread = await rereadLimit(tx, limitId, userId);
      const current = requireLimitCurrency(reread);
      const now = new Date();
      const status = pendingChangeStatus(current, now);

      if (status === null) {
        throw new NoPendingLimitChangeError(limitId);
      }
      if (status === 'waiting') {
        throw new CooldownNotElapsedError();
      }
      if (status === 'expired') {
        await tx
          .update(userLimit)
          .set(NO_PENDING_CHANGE)
          .where(pinnedToLimit(current))
          .returning({ id: userLimit.id });
        await deps.events.emitInTransaction(
          tx,
          'rg.limit.change_expired',
          lapsedPayload(userId, playerId, current),
        );
        await publishMyLimits(deps, tx, userId);
        return { kind: 'expired' as const, existing: current };
      }
      if (current.pendingKind === 'increase' && !isPriceable) {
        throw new UnpriceableLimitCurrencyError(current.pendingCurrency ?? current.currency);
      }

      await deps.events.emitInTransaction(
        tx,
        'rg.limit.change_confirmed',
        actedPayload(userId, playerId, current, meta),
      );

      if (current.pendingKind === 'removal') {
        const deleted = await tx
          .delete(userLimit)
          .where(pinnedToLimit(current))
          .returning({ id: userLimit.id });
        if (deleted.length === 0) {
          throw new NoPendingLimitChangeError(limitId);
        }
        await publishMyLimits(deps, tx, userId, { loosening: true });
        return { kind: 'removed' as const, existing: current };
      }

      const row = findOneOrThrow(
        await tx
          .update(userLimit)
          .set({
            amount: current.pendingAmount,
            minutes: current.pendingMinutes,
            currency: current.pendingCurrency ?? current.currency,
            ...NO_PENDING_CHANGE,
          })
          .where(pinnedToLimit(current))
          .returning(),
        new NoPendingLimitChangeError(limitId),
      );
      await deps.events.emitInTransaction(tx, 'rg.limit.set', {
        userId,
        playerId,
        actorId: userId,
        limitId: row.id,
        type: row.type,
        period: row.period,
        amount: row.amount,
        minutes: row.minutes,
        previousAmount: current.amount,
        previousMinutes: current.minutes,
        currency: toWireCurrency(row.type, row.currency),
        previousCurrency: toWireCurrency(current.type, current.currency),
        initiatedBy: 'player',
        reason: null,
        ip: meta?.ip ?? null,
        userAgent: meta?.userAgent ?? null,
      });
      await publishMyLimits(deps, tx, userId, { loosening: true });
      return { kind: 'raised' as const, existing: current, row };
    }),
  );

  if (outcome.kind === 'expired') {
    throw new LimitChangeExpiredError();
  }

  if (outcome.kind === 'removed') {
    await evaluateUser(deps.monitoring, userId, 'rg.limit.set');
    return null;
  }

  await notifyLimitUpdated(deps.rg, userId, outcome.row, 'player');
  return toLimitView(deps, userId, outcome.row);
}
