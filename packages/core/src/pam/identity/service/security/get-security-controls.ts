import { and, eq, inArray } from 'drizzle-orm';
import {
  type User,
  SOCIAL_PROVIDERS,
  type SecurityControls,
  E164PhoneSchema,
} from '@openora/core/contracts';
import type { DrizzleService } from '@openora/core/server';
import { account, CREDENTIAL_PROVIDER_ID, user } from '../../schema/index.js';
import { isTwoFactorSetupOwed } from '../two-factor/two-factor-setup-policy.service.js';

async function signInMethodsOf(drizzle: DrizzleService, userId: User['id']) {
  const rows = await drizzle.db
    .select({ providerId: account.providerId })
    .from(account)
    .where(
      and(
        eq(account.userId, userId),
        inArray(account.providerId, [CREDENTIAL_PROVIDER_ID, ...SOCIAL_PROVIDERS]),
      ),
    );
  const providerIds = new Set(rows.map((row) => row.providerId));
  const linkedProviders = SOCIAL_PROVIDERS.filter((provider) => providerIds.has(provider));
  return { hasPassword: providerIds.has(CREDENTIAL_PROVIDER_ID), linkedProviders };
}

export async function getSecurityControls(
  drizzle: DrizzleService,
  userId: User['id'],
  trustedDeviceDays: number,
): Promise<SecurityControls | null> {
  const [[row], signInMethods] = await Promise.all([
    drizzle.db
      .select({
        passwordMeetsPolicy: user.passwordMeetsPolicy,
        emailVerified: user.emailVerified,
        phoneNumber: user.phoneNumber,
        phoneVerified: user.phoneVerified,
        twoFactorEnabled: user.twoFactorEnabled,
        loginWithdrawalAlertsEnabled: user.loginWithdrawalAlertsEnabled,
        autoLogoutDuration: user.autoLogoutDuration,
        requireTwoFactorOnLogin: user.requireTwoFactorOnLogin,
        twoFactorSetupPending: user.twoFactorSetupPending,
        withdrawalPinHash: user.withdrawalPinHash,
        antiPhishingCode: user.antiPhishingCode,
      })
      .from(user)
      .where(eq(user.id, userId))
      .limit(1),
    signInMethodsOf(drizzle, userId),
  ]);
  if (!row) {
    return null;
  }
  const phone = E164PhoneSchema.safeParse(row.phoneNumber);
  const { withdrawalPinHash, twoFactorSetupPending, ...rest } = row;
  return {
    ...rest,
    ...signInMethods,
    phoneNumber: phone.success ? phone.data : null,
    phoneVerified: phone.success && row.phoneVerified,
    twoFactorEnabled: row.twoFactorEnabled ?? false,
    withdrawalPinSet: withdrawalPinHash !== null,
    twoFactorSetupRequired: isTwoFactorSetupOwed({ ...rest, twoFactorSetupPending }),
    trustedDeviceDays,
  };
}
