import { eq } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { user } from '../../schema/index.js';
import type { TwoFactorLockoutDeps } from './two-factor.types.js';

export async function resetTwoFactorLockout(
  deps: TwoFactorLockoutDeps,
  userId: User['id'],
): Promise<void> {
  await deps.drizzle.db
    .update(user)
    .set({
      failedTwoFactorAttempts: 0,
      twoFactorLockoutUntil: null,
      lastFailedTwoFactorAt: null,
    })
    .where(eq(user.id, userId));
}
