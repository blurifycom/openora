import { eq } from 'drizzle-orm';
import type { TwoFactorSetupPolicy, User } from '@openora/core/contracts';
import type { DrizzleService } from '@openora/core/server';
import { user } from '../../schema/index.js';

type TwoFactorSetupPolicyServiceDeps = {
  drizzle: DrizzleService;
};

async function isSetupRequired(
  deps: TwoFactorSetupPolicyServiceDeps,
  userId: User['id'],
): Promise<boolean> {
  const [row] = await deps.drizzle.db
    .select({
      requireTwoFactorOnLogin: user.requireTwoFactorOnLogin,
      twoFactorSetupPending: user.twoFactorSetupPending,
      twoFactorEnabled: user.twoFactorEnabled,
    })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  return row ? isTwoFactorSetupOwed(row) : false;
}

export function createTwoFactorSetupPolicyService(deps: TwoFactorSetupPolicyServiceDeps) {
  return {
    isSetupRequired: (userId: User['id']) => isSetupRequired(deps, userId),
  } satisfies TwoFactorSetupPolicy;
}

export type TwoFactorSetupPolicyService = ReturnType<typeof createTwoFactorSetupPolicyService>;

export function isTwoFactorSetupOwed(row: {
  requireTwoFactorOnLogin: boolean;
  twoFactorSetupPending: boolean;
  twoFactorEnabled: boolean | null;
}): boolean {
  return (row.requireTwoFactorOnLogin || row.twoFactorSetupPending) && !row.twoFactorEnabled;
}
