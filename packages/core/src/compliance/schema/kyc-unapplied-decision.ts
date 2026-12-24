import { index, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { KYC_TIERS, KYC_VENDOR_STATUSES } from '@openora/core/contracts';
import { KYC_UNAPPLIED_REASONS } from '../contract/shared.js';

export const kycUnappliedDecision = pgTable(
  'kyc_unapplied_decision',
  {
    id: uuid().primaryKey().defaultRandom(),
    referenceId: text().notNull(),
    tier: text({ enum: KYC_TIERS }),
    status: text({ enum: KYC_VENDOR_STATUSES }).notNull(),
    reason: text({ enum: KYC_UNAPPLIED_REASONS }).notNull(),
    receivedAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('kyc_unapplied_decision_reference_id_tier_key')
      .on(t.referenceId, t.tier)
      .nullsNotDistinct(),
    index('kyc_unapplied_decision_received_at_idx').on(t.receivedAt),
  ],
);

export type KycUnappliedDecision = typeof kycUnappliedDecision.$inferSelect;
