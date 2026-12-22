import { MINUTE_MS } from '@openora/core/contracts';
import { type NodeHeaders, extractClientMeta, assertRateLimit } from '@openora/core/server';
import { isUsernameAllowed } from '../../../shared/username.js';
import type { IdentityDeps } from '../shared/deps.js';
import { findUserIdByUsername } from './find-user-id-by-username.js';

const USERNAME_AVAILABILITY_RATE_LIMIT = { limit: 30, windowMs: MINUTE_MS };

export async function isUsernameAvailable(
  deps: IdentityDeps,
  username: string,
  reqHeaders: NodeHeaders,
) {
  const { ip } = extractClientMeta(reqHeaders);
  await assertRateLimit(
    deps.limiter,
    `check-username:${ip ?? 'unknown'}`,
    USERNAME_AVAILABILITY_RATE_LIMIT,
  );
  return {
    available:
      isUsernameAllowed(username, deps.platformConfig?.reservedUsernames) &&
      !(await findUserIdByUsername(deps, username)),
  };
}
