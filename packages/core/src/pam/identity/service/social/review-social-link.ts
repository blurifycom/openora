import { eq } from 'drizzle-orm';
import type { ClientMeta, User } from '@openora/core/contracts';
import { getCurrentClientMeta } from '@openora/core/server';
import { user } from '../../schema/index.js';
import type { IdentityDeps } from '../shared/deps.js';
import { matchesAudience } from '../shared/matches-audience.js';

export async function reviewSocialLink(deps: IdentityDeps, { userId }: { userId: User['id'] }) {
  const [linked] = await deps.drizzle.db
    .select({ email: user.email, role: user.role })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  if (!linked) {
    return 'unknown' as const;
  }
  return refuseNonPlayerAudience(deps, linked, getCurrentClientMeta())
    ? ('account_restricted' as const)
    : null;
}

export function refuseNonPlayerAudience(
  deps: IdentityDeps,
  { email, role }: Pick<typeof user.$inferSelect, 'email' | 'role'>,
  { ip, userAgent }: ClientMeta,
) {
  if (matchesAudience(role, 'player')) {
    return false;
  }
  deps.events.emit('identity.user.login.failed', {
    email,
    reason: 'audience_mismatch',
    ip,
    userAgent,
  });
  return true;
}
