import {
  type User,
  type RgInitiator,
  type ClientMeta,
  limitSlotKey,
} from '@openora/core/contracts';
import { withAdvisoryXactLock, moneyCompare } from '@openora/core/server';
import type { SetPlayerLimitInput, Limit } from '../../contract/index.js';
import { notifyRgPlayer } from '../shared/notify-rg-player.js';
import { assertLimitOrdering } from './assert-limit-ordering.js';
import type { RgDeps } from './deps.js';
import { isWeakening } from './is-weakening.js';
import { readLimitSlot, assertNoTwinIn, comparableLimit } from './read-limit-slot.js';
import { UnpriceableLimitCurrencyError, LimitRaiseNotAllowedError } from './rg-limit.errors.js';
import type { UserLimit } from '../../schema/index.js';
import { toDbCurrency, limitChangeCurrencies, toWireCurrency, toLimitDto } from './to-limit-dto.js';
import { writeLimitRow } from './write-limit-row.js';

export async function isLimitCurrencyPriceable(
  deps: RgDeps,
  currency: string | null,
): Promise<boolean> {
  if (currency === null || deps.walletCurrencies.has(currency)) {
    return true;
  }
  return (await deps.rates.getRate(currency, deps.pivotCurrency)) !== null;
}

export async function setPlayerLimit(
  deps: RgDeps,
  {
    userId,
    input,
    actorId,
    initiatedBy,
    meta,
  }: {
    userId: User['id'];
    input: SetPlayerLimitInput;
    actorId: User['id'];
    initiatedBy: RgInitiator;
    meta?: ClientMeta;
  },
): Promise<Limit> {
  const isPriceable = await isLimitCurrencyPriceable(deps, input.currency);
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);
  const row = await deps.drizzle.db.transaction((tx) =>
    withAdvisoryXactLock(tx, limitSlotKey(userId, input.type, input.period), async () => {
      const existing = await readLimitSlot(tx, userId, input.type, input.period);
      if (existing?.currency === null) {
        await assertNoTwinIn(tx, existing, toDbCurrency(input.type, input.currency));
      }
      const resolvedExisting = existing && (await comparableLimit(tx, existing));
      if (!isPriceable && existing?.currency !== toDbCurrency(input.type, input.currency)) {
        throw new UnpriceableLimitCurrencyError(input.currency);
      }
      if (existing && resolvedExisting === null) {
        if (input.amount === null || moneyCompare(input.amount, '0') !== 0) {
          throw new LimitRaiseNotAllowedError(existing, input);
        }
      } else if (resolvedExisting && (await isWeakening(resolvedExisting, input, deps.rates, tx))) {
        throw new LimitRaiseNotAllowedError(resolvedExisting, input);
      }
      if (input.type !== 'session' && input.amount !== null && input.currency !== null) {
        await assertLimitOrdering(
          tx,
          userId,
          input.type,
          input.period,
          { amount: input.amount, currency: toDbCurrency(input.type, input.currency) },
          deps.rates,
        );
      }
      const written = await writeLimitRow(tx, userId, existing, input);
      if (existing?.pendingKind) {
        await deps.events.emitInTransaction(tx, 'rg.limit.change_cancelled', {
          userId,
          playerId,
          actorId,
          limitId: written.id,
          type: input.type,
          period: input.period,
          kind: existing.pendingKind,
          previousAmount: existing.amount,
          previousMinutes: existing.minutes,
          requestedAmount: existing.pendingAmount,
          requestedMinutes: existing.pendingMinutes,
          ...limitChangeCurrencies(existing),
          initiatedBy,
          ip: meta?.ip ?? null,
          userAgent: meta?.userAgent ?? null,
        });
      }
      await deps.events.emitInTransaction(tx, 'rg.limit.set', {
        userId,
        playerId,
        actorId,
        limitId: written.id,
        type: input.type,
        period: input.period,
        amount: input.amount,
        minutes: input.minutes,
        previousAmount: existing?.amount ?? null,
        previousMinutes: existing?.minutes ?? null,
        currency: toWireCurrency(written.type, written.currency),
        previousCurrency: toWireCurrency(input.type, resolvedExisting?.currency ?? null),
        initiatedBy,
        reason: input.reason,
        ip: meta?.ip ?? null,
        userAgent: meta?.userAgent ?? null,
      });
      await deps.limitsPublisher.publish(tx, userId);
      return written;
    }),
  );
  await notifyLimitUpdated(deps, userId, row, initiatedBy);
  return toLimitDto(row);
}

export async function notifyLimitUpdated(
  deps: RgDeps,
  userId: User['id'],
  row: UserLimit,
  initiatedBy: RgInitiator,
): Promise<void> {
  await notifyRgPlayer(
    deps,
    userId,
    {
      key: 'rgLimitUpdated',
      data: {
        period: row.period,
        type: row.type,
        amount: row.amount,
        currency: toWireCurrency(row.type, row.currency),
        minutes: row.minutes,
        initiatedBy,
      },
    },
    `${row.id}:${row.updatedAt.toISOString()}`,
  );
}
