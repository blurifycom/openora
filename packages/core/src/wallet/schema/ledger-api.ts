import { sql } from 'drizzle-orm';
import {
  pgEnum,
  pgTable,
  text,
  jsonb,
  uuid,
  decimal,
  timestamp,
  primaryKey,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { LEDGER_V1_KEYED_OPERATIONS, MONEY_PRECISION, MONEY_SCALE } from '@openora/core/contracts';

export const ledgerApiOperationEnum = pgEnum('ledger_api_operation', LEDGER_V1_KEYED_OPERATIONS);

export const ledgerApiRequest = pgTable(
  'ledger_api_request',
  {
    providerName: text().notNull(),
    providerRefId: text().notNull(),
    operation: ledgerApiOperationEnum().notNull(),
    fingerprint: text().notNull(),
    targetRefId: text(),
    response: jsonb().notNull(),
    userId: uuid(),
    amount: decimal({ precision: MONEY_PRECISION, scale: MONEY_SCALE }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.providerName, t.providerRefId] }),
    index('ledger_api_request_created_at_idx').on(t.createdAt),
    uniqueIndex('ledger_api_request_target_ref_key')
      .on(t.providerName, t.targetRefId)
      .where(sql`${t.targetRefId} IS NOT NULL`),
  ],
);
