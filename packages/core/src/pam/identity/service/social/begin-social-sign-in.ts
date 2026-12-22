import * as z from 'zod';
import { ORPCError } from '@orpc/server';
import {
  type StartSocialSignInInput,
  makeRateLimitKey,
  RATE_LIMIT_KEYS,
} from '@openora/core/contracts';
import {
  type NodeHeaders,
  extractClientMeta,
  assertRateLimit,
  isTrustedSocialRedirect,
  startSocialSignIn,
} from '@openora/core/server';
import { nodeHeadersToHeaders } from '../../../shared/headers-mapper.js';
import { REGISTER_RATE_LIMIT } from '../registration/register-user.js';
import type { IdentityDeps } from '../shared/deps.js';
import { ensureOk } from '../shared/ensure-ok.js';
import { forwardCookies } from '../shared/forward-cookies.js';
import type { SocialSignInContext } from './parse-social-context.js';

const SignInSocialResponseSchema = z.object({ url: z.url() });

export async function beginSocialSignIn(
  deps: IdentityDeps,
  input: StartSocialSignInInput,
  reqHeaders: NodeHeaders,
  resHeaders: Headers,
) {
  const social = deps.social;
  if (!social?.providers[input.provider]) {
    throw new ORPCError('BAD_REQUEST', { message: 'Sign-in provider is unavailable' });
  }
  const registration = deps.platformConfig?.registration;
  if (!registration || !deps.playerProvisioning) {
    throw new ORPCError('FORBIDDEN', { message: 'Registration is unavailable' });
  }
  const { ip, userAgent } = extractClientMeta(reqHeaders);
  await assertRateLimit(
    deps.limiter,
    makeRateLimitKey(RATE_LIMIT_KEYS.SOCIAL_SIGN_IN_IP, ip ?? 'unknown'),
    REGISTER_RATE_LIMIT,
  );
  const geo = deps.geoCheck ? await deps.geoCheck.checkAccess(ip) : null;
  if (geo && !geo.allowed) {
    throw new ORPCError('FORBIDDEN', { message: 'Registration is unavailable' });
  }
  for (const url of [input.callbackURL, input.errorCallbackURL]) {
    if (!(await isTrustedSocialRedirect(deps.auth, url))) {
      throw new ORPCError('BAD_REQUEST', { message: 'Redirect URL is not allowed' });
    }
  }
  const serverContext: SocialSignInContext = {
    provider: input.provider,
    termsVersion: registration.termsVersion,
    consentAt: new Date().toISOString(),
    ip,
    userAgent,
    countryCode: geo?.countryCode ?? null,
    ...(input.acquisition ? { acquisition: input.acquisition } : {}),
    ...(input.timezone ? { timezone: input.timezone } : {}),
  };
  const response = await startSocialSignIn(deps.auth, {
    provider: input.provider,
    callbackURL: input.callbackURL,
    errorCallbackURL: input.errorCallbackURL,
    serverContext,
    headers: nodeHeadersToHeaders(reqHeaders),
  });
  await ensureOk(response, { genericMessage: 'Sign-in is unavailable' });
  forwardCookies(response, resHeaders);
  return SignInSocialResponseSchema.parse(await response.json());
}
