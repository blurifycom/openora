import { pgTable, uuid, text, timestamp, uniqueIndex, index } from 'drizzle-orm/pg-core';
import { user } from './user.js';

export const adminTrustedDevice = pgTable(
  'admin_trusted_device',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid()
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    deviceHash: text().notNull(),
    label: text().notNull(),
    ipAddress: text(),
    userAgent: text(),
    lastUsedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    revokedAt: timestamp({ withTimezone: true }),
    revokedBy: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('admin_trusted_device_user_hash_idx').on(t.userId, t.deviceHash),
    index('admin_trusted_device_expires_at_idx').on(t.expiresAt),
  ],
);

export type AdminTrustedDevice = typeof adminTrustedDevice.$inferSelect;
