import { ORPCError } from '@orpc/server';
import type { SocialCallbackInput } from '@openora/core/contracts';
import {
  type NodeHeaders,
  completeSocialSignIn,
  normalizeSocialRedirect,
} from '@openora/core/server';
import { nodeHeadersToHeaders } from '../../../shared/headers-mapper.js';
import type { IdentityDeps } from '../shared/deps.js';
import { forwardCookies } from '../shared/forward-cookies.js';

export async function socialCallback(
  deps: IdentityDeps,
  input: SocialCallbackInput,
  reqHeaders: NodeHeaders,
  resHeaders: Headers,
) {
  const social = deps.social;
  if (!social) {
    throw new ORPCError('NOT_FOUND', { message: 'Sign-in provider is unavailable' });
  }
  const { provider, ...query } = input;
  const response = await completeSocialSignIn(deps.auth, {
    provider,
    query: Object.fromEntries(
      Object.entries(query).filter((entry): entry is [string, string] => entry[1] !== undefined),
    ),
    headers: nodeHeadersToHeaders(reqHeaders),
  });
  const location = response.headers.get('location');
  forwardCookies(response, resHeaders);
  const [fallbackOrigin = social.baseURL] = social.trustedOrigins;
  const target = location
    ? normalizeSocialRedirect(location, social)
    : normalizeSocialRedirect(`${fallbackOrigin}?error=unknown`, social);
  return { status: 302 as const, headers: { location: target } };
}
