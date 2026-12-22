import { limitSlotKey } from '@openora/core/contracts';
import type { User, ClientMeta } from '@openora/core/contracts';
import { withAdvisoryXactLock } from '@openora/core/server';
import type { UpsertLimitInput, LimitView } from '../../contract/index.js';
import { isWeakening } from '../rg-limit/is-weakening.js';
import { readLimitSlot } from '../rg-limit/read-limit-slot.js';
import { requireLimitCurrency } from '../rg-limit/require-limit-currency.js';
import { UnpriceableLimitCurrencyError } from '../rg-limit/rg-limit.errors.js';
import { isLimitCurrencyPriceable, notifyLimitUpdated } from '../rg-limit/set-player-limit.js';
import { toDbCurrency, toWireCurrency } from '../rg-limit/to-limit-dto.js';
import { writeLimitRow } from '../rg-limit/write-limit-row.js';
import type { RgSelfDeps } from '../rg-self-service/deps.js';
import { toLimitView } from '../rg-self-service/to-limit-view.js';
import { actedPayload } from './acted-payload.js';
import { assertMyLimitOrdering } from './assert-my-limit-ordering.js';
import { parkLimitChange, emitLimitChangeRequested } from './park-limit-change.js';
import { publishMyLimits } from './publish-my-limits.js';

export async function upsertMyLimit(
  deps: RgSelfDeps,
  userId: User['id'],
  input: UpsertLimitInput,
  meta?: ClientMeta,
): Promise<LimitView> {
  const isPriceable = await isLimitCurrencyPriceable(deps.rg, input.currency);
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);
  const outcome = await deps.drizzle.db.transaction((tx) =>
    withAdvisoryXactLock(tx, limitSlotKey(userId, input.type, input.period), async () => {
      const existing = await readLimitSlot(tx, userId, input.type, input.period);

      const resolvedExisting = existing && requireLimitCurrency(existing);
      const weakens =
        resolvedExisting !== undefined &&
        (await isWeakening(resolvedExisting, input, deps.rates, tx));
      const keepsCurrency = resolvedExisting?.currency === toDbCurrency(input.type, input.currency);
      if (!isPriceable && (weakens || !keepsCurrency)) {
        throw new UnpriceableLimitCurrencyError(input.currency);
      }
      if (existing && weakens) {
        await assertMyLimitOrdering(deps, tx, userId, input);
        const parked = await parkLimitChange(deps, tx, {
          existing,
          kind: 'increase',
          target: input,
        });
        await emitLimitChangeRequested(deps, tx, {
          userId,
          playerId,
          previous: existing,
          row: parked,
          meta,
        });
        await publishMyLimits(deps, tx, userId);
        return { applied: false as const, row: parked };
      }
      await assertMyLimitOrdering(deps, tx, userId, input);
      const row = await writeLimitRow(tx, userId, existing, input);
      if (existing?.pendingKind) {
        await deps.events.emitInTransaction(
          tx,
          'rg.limit.change_cancelled',
          actedPayload(userId, playerId, existing, meta),
        );
      }
      await deps.events.emitInTransaction(tx, 'rg.limit.set', {
        userId,
        playerId,
        actorId: userId,
        limitId: row.id,
        type: row.type,
        period: row.period,
        amount: row.amount,
        minutes: row.minutes,
        previousAmount: existing?.amount ?? null,
        previousMinutes: existing?.minutes ?? null,
        currency: toWireCurrency(row.type, row.currency),
        previousCurrency: toWireCurrency(row.type, resolvedExisting?.currency ?? null),
        initiatedBy: 'player',
        reason: null,
        ip: meta?.ip ?? null,
        userAgent: meta?.userAgent ?? null,
      });
      await publishMyLimits(deps, tx, userId);
      return { applied: true as const, row };
    }),
  );

  if (!outcome.applied) {
    return toLimitView(deps, userId, outcome.row);
  }
  await notifyLimitUpdated(deps.rg, userId, outcome.row, 'player');
  return toLimitView(deps, userId, outcome.row);
}
