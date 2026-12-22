import { eq } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { user } from '../../schema/index.js';
import type { IdentityDeps } from '../shared/deps.js';

export const NO_ROLE = { role: 'player' };

export async function findAccountRole(deps: IdentityDeps, userId: User['id']) {
  const [row] = await deps.drizzle.db
    .select({ role: user.role })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  return row?.role ?? null;
}

export async function accountRole(deps: IdentityDeps, userId: User['id']) {
  const [row] = await deps.drizzle.db
    .select({ role: user.role })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  return row ?? NO_ROLE;
}
