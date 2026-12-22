import { eq } from 'drizzle-orm';
import type { User, TwoFactorDeliveryMethod } from '@openora/core/contracts';
import { user } from '../../schema/index.js';
import type { IdentityDeps } from '../shared/deps.js';

export async function setTwoFactorMethod(
  deps: IdentityDeps,
  userId: User['id'],
  method: TwoFactorDeliveryMethod | null,
): Promise<void> {
  await deps.drizzle.db.update(user).set({ twoFactorMethod: method }).where(eq(user.id, userId));
}
