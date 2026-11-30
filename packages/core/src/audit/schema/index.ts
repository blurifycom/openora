import {
  pgTable,
  uuid,
  pgEnum,
  text,
  timestamp,
  jsonb,
  index,
  bigserial,
  bigint,
  integer,
  check,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { ACTOR_TYPES } from '../contract/index.js';

export const actorTypeEnum = pgEnum('audit_actor_type', ACTOR_TYPES);

export const auditLog = pgTable(
  'audit_log',
  {
    id: uuid().primaryKey().defaultRandom(),
    actorId: text(),
    actorType: actorTypeEnum().notNull(),
    action: text().notNull(),
    resourceType: text().notNull(),
    resourceId: text(),
    before: jsonb().$type<Record<string, unknown>>(),
    after: jsonb().$type<Record<string, unknown>>(),
    ip: text(),
    userAgent: text(),
    correlationId: text(),
    result: text(),
    seq: bigserial({ mode: 'number' }).notNull(),
    prevHash: text(),
    hash: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    eventId: uuid(),
  },
  (t) => [
    index('audit_log_actor_id_idx').on(t.actorId),
    index('audit_log_resource_id_idx').on(t.resourceId),
    index('audit_log_after_user_id_idx').on(sql`(${t.after}->>'userId')`),
    index('audit_log_action_idx').on(t.action),
    index('audit_log_resource_type_idx').on(t.resourceType),
    index('audit_log_created_at_idx').on(t.createdAt),
    index('audit_log_seq_idx').on(t.seq),
  ],
);

export const auditHashEpoch = pgTable(
  'audit_hash_epoch',
  {
    version: integer().primaryKey(),
    fromSeq: bigint({ mode: 'number' }).notNull().unique('audit_hash_epoch_from_seq_key'),
    recordedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('audit_hash_epoch_version_positive', sql`${t.version} > 0`),
    check('audit_hash_epoch_from_seq_positive', sql`${t.fromSeq} > 0`),
  ],
);

export type AuditHashEpoch = typeof auditHashEpoch.$inferSelect;

export const HASH_VERSION = 2;

export const HASH_EPOCH_PRESENT_SQL = `SELECT to_regclass('public.audit_hash_epoch') IS NOT NULL AS present`;

export type AuditLog = typeof auditLog.$inferSelect;
export type AuditLogInsert = typeof auditLog.$inferInsert;

export const CHAIN_SPLIT_MARK = 'audit chain in a database of its own';

export const CHAIN_MOVED_TRIGGER = 'audit_log_moved';

export const CHAIN_SPLIT_SQL = `SELECT coalesce(obj_description(
     to_regprocedure('audit_outbox_deny_unshipped_delete()'), 'pg_proc') = '${CHAIN_SPLIT_MARK}',
   false) AS split`;
