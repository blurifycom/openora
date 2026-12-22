import { type NodeHeaders, extractClientMeta } from '@openora/core/server';
import { nodeHeadersToHeaders } from '../../../shared/headers-mapper.js';
import { endSignIn } from './end-sign-in.js';
import { SUCCESS } from '../shared/auth-api.js';
import type { IdentityDeps } from '../shared/deps.js';
import { forwardCookies } from '../shared/forward-cookies.js';
import type { BetterAuthUser } from '../shared/to-user.js';

export async function signOut(deps: IdentityDeps, reqHeaders: NodeHeaders, resHeaders: Headers) {
  const { ip, userAgent } = extractClientMeta(reqHeaders);
  const headers = nodeHeadersToHeaders(reqHeaders);
  const session = await deps.auth.api.getSession({ headers });
  const userId = (session?.user as BetterAuthUser | undefined)?.id;
  if (userId && session) {
    await endSignIn(deps.sessions, userId, session.session.id);
  }
  const authResponse = await deps.auth.api.signOut({ headers, asResponse: true });
  forwardCookies(authResponse, resHeaders);
  if (userId) {
    deps.events.emit('identity.user.logout', {
      userId,
      playerId: await deps.identityReader.getPlayerIdByUserIdSafe(userId),
      ip,
      userAgent,
    });
  }
  return SUCCESS;
}
