import { eq, sql } from 'drizzle-orm';
import { user } from '../../schema/index.js';
import type { IdentityDeps } from '../shared/deps.js';

export async function findUserIdByUsername(deps: IdentityDeps, username: string) {
  const [row] = await deps.drizzle.db
    .select({ id: user.id })
    .from(user)
    .where(eq(sql`lower(${user.username})`, username.toLowerCase()))
    .limit(1);
  return row?.id ?? null;
}
