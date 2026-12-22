import { eq } from 'drizzle-orm';
import type { User, ClientMeta } from '@openora/core/contracts';
import { user } from '../../schema/index.js';
import { assertAccountNotBlocked } from '../eligibility/assert-account-not-blocked.js';
import type { IdentityDeps } from '../shared/deps.js';

export async function assertChallengedAccountNotBlocked(
  deps: IdentityDeps,
  userId: User['id'],
  meta: ClientMeta,
) {
  const [account] = await deps.drizzle.db
    .select({
      id: user.id,
      isActive: user.isActive,
      rgBlocked: user.rgBlocked,
      rgBlockedUntil: user.rgBlockedUntil,
    })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  if (account) {
    await assertLoginNotBlocked(deps, account, meta);
  }
}

export function assertLoginNotBlocked(
  deps: IdentityDeps,
  account: { id: User['id']; isActive: boolean; rgBlocked: boolean; rgBlockedUntil: Date | null },
  meta: ClientMeta,
): Promise<string | null> {
  return assertAccountNotBlocked({ drizzle: deps.drizzle, events: deps.events }, account, meta, {
    revokeSessions: true,
    errorData: {
      rgBlocked: { code: 'RG_BLOCKED' },
      suspended: { code: 'ACCOUNT_SUSPENDED' },
      inactive: { code: 'ACCOUNT_INACTIVE' },
    },
  });
}
