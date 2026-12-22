import { eq } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { user } from '../../schema/index.js';
import type { IdentityDeps } from '../shared/deps.js';

export async function requiresTwoFactorEveryLogin(
  deps: IdentityDeps,
  userId: User['id'] | null | undefined,
): Promise<boolean> {
  if (!userId) {
    return false;
  }
  const [row] = await deps.drizzle.db
    .select({ requireTwoFactorOnLogin: user.requireTwoFactorOnLogin })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  return row?.requireTwoFactorOnLogin ?? false;
}
