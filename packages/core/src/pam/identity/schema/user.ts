import { sql } from 'drizzle-orm';
import {
  pgEnum,
  pgTable,
  uuid,
  text,
  boolean,
  timestamp,
  integer,
  uniqueIndex,
  index,
} from 'drizzle-orm/pg-core';
import {
  THEMES,
  TWO_FACTOR_DELIVERY_METHODS,
  AUTO_LOGOUT_DURATIONS,
} from '@openora/core/contracts';

export const userThemeEnum = pgEnum('user_theme', THEMES);

export const twoFactorMethodEnum = pgEnum('two_factor_method', TWO_FACTOR_DELIVERY_METHODS);

export const autoLogoutDurationEnum = pgEnum('auto_logout_duration', AUTO_LOGOUT_DURATIONS);

export const user = pgTable(
  'user',
  {
    id: uuid().primaryKey().defaultRandom(),
    name: text().notNull(),
    username: text().notNull(),
    email: text().notNull().unique(),
    registeredEmail: text(),
    emailVerified: boolean().notNull().default(false),
    image: text(),
    theme: userThemeEnum().notNull().default('system'),
    language: text().notNull().default('en'),
    role: text().notNull().default('player'),
    isActive: boolean().notNull().default(true),
    banned: boolean().default(false),
    banReason: text(),
    banExpires: timestamp({ withTimezone: true }),
    playEligibilityVersion: integer().notNull().default(0),
    twoFactorEnabled: boolean().default(false),
    twoFactorMethod: twoFactorMethodEnum(),
    phoneNumber: text().unique(),
    phoneVerified: boolean().notNull().default(false),
    phoneVerifiedAt: timestamp({ withTimezone: true }),
    passwordMeetsPolicy: boolean().notNull().default(false),
    loginWithdrawalAlertsEnabled: boolean().notNull().default(false),
    autoLogoutDuration: autoLogoutDurationEnum().notNull().default('7d'),
    requireTwoFactorOnLogin: boolean().notNull().default(false),
    twoFactorSetupPending: boolean().notNull().default(false),
    withdrawalPinHash: text(),
    withdrawalPinSetAt: timestamp({ withTimezone: true }),
    withdrawalPinFailedAttempts: integer().notNull().default(0),
    withdrawalPinLockedUntil: timestamp({ withTimezone: true }),
    antiPhishingCode: text(),
    failedLoginAttempts: integer().notNull().default(0),
    lockoutUntil: timestamp({ withTimezone: true }),
    failedTwoFactorAttempts: integer().notNull().default(0),
    twoFactorLockoutUntil: timestamp({ withTimezone: true }),
    twoFactorLockoutCount: integer().notNull().default(0),
    lastFailedTwoFactorAt: timestamp({ withTimezone: true }),
    lockoutCount: integer().notNull().default(0),
    lastLockoutAt: timestamp({ withTimezone: true }),
    lastFailedLoginAt: timestamp({ withTimezone: true }),
    rgBlocked: boolean().notNull().default(false),
    rgBlockedUntil: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
      .notNull()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    uniqueIndex('user_username_unique').on(sql`lower(${t.username})`),
    index('user_email_trgm_idx').using('gin', sql`${t.email} gin_trgm_ops`),
    index('user_username_trgm_idx').using('gin', sql`${t.username} gin_trgm_ops`),
    index('user_created_at_idx').on(t.createdAt),
    index('user_staff_name_idx')
      .on(t.name, t.id)
      .where(sql`${t.role} <> 'player'`),
  ],
);

export type User = typeof user.$inferSelect;
