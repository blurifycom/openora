import { sql } from 'drizzle-orm';
import {
  LimitTypeSchema,
  LimitPeriodSchema,
  LimitChangeKindSchema,
  MoneyAmountSchema,
  CurrencyTickerSchema,
} from '@openora/core/contracts';
import type { SerializedRow } from '@openora/core/server';
import type { MyRgHistoryEntry } from '../../contract/index.js';
import { auditLog, type AuditLog } from '../../schema/index.js';
import { isRecord } from '../shared/is-record.js';

export const RG_LIMIT_ACTION_PREFIX = 'rg.limit.';

const RG_LIMIT_CONFIRMED = 'rg.limit.change_confirmed';

export const isConfirmedRaise = (action: string, after: unknown) =>
  action === RG_LIMIT_CONFIRMED && isRecord(after) && after['kind'] === 'increase';

export const notConfirmedRaise = sql`not (${auditLog.action} = ${RG_LIMIT_CONFIRMED} and coalesce(${auditLog.after}->>'kind', '') = 'increase')`;

function pick<T>(
  schema: { safeParse: (v: unknown) => { success: boolean; data?: T } },
  value: unknown,
): T | null {
  const result = schema.safeParse(value);
  return result.success ? (result.data ?? null) : null;
}

export type RgHistoryRow = Pick<
  SerializedRow<AuditLog, 'createdAt'>,
  'id' | 'action' | 'actorType' | 'createdAt'
> & {
  after: unknown;
};

export function toMyRgHistoryEntry(row: RgHistoryRow): MyRgHistoryEntry {
  const after = isRecord(row.after) ? row.after : {};
  const isSet = row.action === 'rg.limit.set';
  const newAmountRaw = isSet ? after['amount'] : after['requestedAmount'];
  const newMinutesRaw = isSet ? after['minutes'] : after['requestedMinutes'];

  return {
    id: row.id,
    action: row.action,
    actorType: row.actorType,
    createdAt: row.createdAt,
    type: pick(LimitTypeSchema, after['type']),
    period: pick(LimitPeriodSchema, after['period']),
    kind: pick(LimitChangeKindSchema, after['kind']),
    previousAmount: pick(MoneyAmountSchema, after['previousAmount']),
    newAmount: pick(MoneyAmountSchema, newAmountRaw),
    currency: pick(CurrencyTickerSchema, after['currency']),
    previousCurrency: pick(CurrencyTickerSchema, after['previousCurrency']),
    previousMinutes: typeof after['previousMinutes'] === 'number' ? after['previousMinutes'] : null,
    newMinutes: typeof newMinutesRaw === 'number' ? newMinutesRaw : null,
    effectiveAt: typeof after['effectiveAt'] === 'string' ? after['effectiveAt'] : null,
    expiresAt: typeof after['expiresAt'] === 'string' ? after['expiresAt'] : null,
  };
}
