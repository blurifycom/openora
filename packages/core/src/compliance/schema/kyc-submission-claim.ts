import { pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { KYC_TIERS } from '@openora/core/contracts';

export const kycSubmissionClaim = pgTable(
  'kyc_submission_claim',
  {
    userId: uuid().notNull(),
    tier: text({ enum: KYC_TIERS }).notNull(),
    token: uuid().notNull(),
    claimedAt: timestamp({ withTimezone: true, mode: 'string' }).notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.tier] })],
);

export type KycSubmissionClaim = typeof kycSubmissionClaim.$inferSelect;
