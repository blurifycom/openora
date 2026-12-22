import { eq } from 'drizzle-orm';
import type { User, TwoFactorDeliveryMethod } from '@openora/core/contracts';
import { user } from '../../schema/index.js';
import type { IdentityDeps } from '../shared/deps.js';

export async function resolveTwoFactorMethod(
  deps: IdentityDeps,
  userId: User['id'],
): Promise<TwoFactorDeliveryMethod> {
  const [row] = await deps.drizzle.db
    .select({ twoFactorMethod: user.twoFactorMethod })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  return row?.twoFactorMethod ?? 'app';
}
