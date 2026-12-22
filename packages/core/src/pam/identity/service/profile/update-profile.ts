import {
  type PlatformConfig,
  isAllowedHttpsUrl,
  isAllowedUrlPrefix,
  type UpdateProfileInput,
  AvatarRefusedError,
} from '@openora/core/contracts';
import { type NodeHeaders, extractClientMeta } from '@openora/core/server';
import { nodeHeadersToHeaders } from '../../../shared/headers-mapper.js';
import { assertSupportedLanguage } from '../../../shared/language.js';
import { authApi } from '../shared/auth-api.js';
import type { IdentityDeps } from '../shared/deps.js';
import { ensureOk } from '../shared/ensure-ok.js';
import { type BetterAuthUser, toUser } from '../shared/to-user.js';
import { AvatarHostNotAllowedError } from './profile.errors.js';

function isAllowedAvatarUrl(
  image: string,
  config: PlatformConfig['identity'] | undefined,
): boolean {
  return (
    isAllowedHttpsUrl(image, config?.allowedAvatarHosts ?? []) ||
    isAllowedUrlPrefix(image, config?.allowedAvatarUrlPrefixes ?? [])
  );
}

export async function updateProfile(
  deps: IdentityDeps,
  input: UpdateProfileInput,
  reqHeaders: NodeHeaders,
) {
  if (input.language !== undefined) {
    assertSupportedLanguage(input.language, deps.platformConfig);
  }
  if (
    typeof input.image === 'string' &&
    !isAllowedAvatarUrl(input.image, deps.platformConfig?.identity)
  ) {
    throw new AvatarHostNotAllowedError();
  }
  const { ip, userAgent } = extractClientMeta(reqHeaders);
  const headers = nodeHeadersToHeaders(reqHeaders);
  if (typeof input.image === 'string' && deps.avatarPolicy) {
    const caller = await deps.auth.api.getSession({ headers });
    if (caller) {
      const reason = await deps.avatarPolicy.refusalReason({
        userId: caller.user.id,
        image: input.image,
      });
      if (reason !== null) {
        throw new AvatarRefusedError(reason);
      }
    }
  }
  const { name, image, theme, language } = input;
  const res = await authApi(deps).updateUser({
    body: { name, image, theme, language },
    headers,
    asResponse: true,
  });
  await ensureOk(res);
  const session = await deps.auth.api.getSession({ headers });
  const current = session?.user as BetterAuthUser | undefined;
  if (current) {
    deps.events.emit('identity.profile.updated', {
      userId: current.id,
      playerId: await deps.identityReader.getPlayerIdByUserIdSafe(current.id),
      ip,
      userAgent,
    });
  }
  if (!current) {
    throw new Error('Profile update succeeded but session could not be re-read');
  }
  return { user: toUser(current) };
}
