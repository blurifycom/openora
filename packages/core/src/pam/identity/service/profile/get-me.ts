import type { LoginAudience } from '@openora/core/contracts';
import { type NodeHeaders, userRole } from '@openora/core/server';
import { nodeHeadersToHeaders } from '../../../shared/headers-mapper.js';
import type { IdentityDeps } from '../shared/deps.js';
import { matchesAudience } from '../shared/matches-audience.js';
import { toUser, type BetterAuthUser } from '../shared/to-user.js';

export async function getMe(deps: IdentityDeps, reqHeaders: NodeHeaders, audience: LoginAudience) {
  const headers = nodeHeadersToHeaders(reqHeaders);
  const session = await deps.auth.api.getSession({ headers });
  if (!session?.user) {
    return null;
  }
  return matchesAudience(userRole(session.user) ?? 'player', audience)
    ? toUser(session.user as BetterAuthUser)
    : null;
}
