import { ORPCError } from '@orpc/server';
import type { RegenerateBackupCodesInput } from '@openora/core/contracts';
import { type NodeHeaders, extractClientMeta, assertRateLimit } from '@openora/core/server';
import { nodeHeadersToHeaders } from '../../../shared/headers-mapper.js';
import { authApi } from '../shared/auth-api.js';
import { currentUserId } from '../shared/current-user-id.js';
import type { IdentityDeps } from '../shared/deps.js';
import { ensureOk } from '../shared/ensure-ok.js';
import { forwardCookies } from '../shared/forward-cookies.js';
import { revokeAllTrustedDevices } from '../device/revoke-all-trusted-devices.js';
import { assertFreshSecondFactor } from './assert-fresh-second-factor.js';
import { TWO_FACTOR_PASSWORD_RATE_LIMIT } from './enable-two-factor.js';

export async function regenerateBackupCodes(
  deps: IdentityDeps,
  input: RegenerateBackupCodesInput,
  reqHeaders: NodeHeaders,
  resHeaders: Headers,
) {
  const { ip, userAgent } = extractClientMeta(reqHeaders);
  const headers = nodeHeadersToHeaders(reqHeaders);
  const userId = await currentUserId(deps, headers);
  await assertRateLimit(
    deps.limiter,
    `backupCodes:${userId ?? 'anonymous'}`,
    TWO_FACTOR_PASSWORD_RATE_LIMIT,
  );
  if (!userId) {
    throw new ORPCError('UNAUTHORIZED', { message: 'Not signed in' });
  }
  const stepUpMethod = await assertFreshSecondFactor(deps, {
    userId,
    headers,
    meta: { ip, userAgent },
    password: input.password,
    code: input.code,
    method: 'live',
  });

  const res = await authApi(deps).generateBackupCodes({
    body: { password: input.password },
    headers,
    asResponse: true,
  });
  await ensureOk(res);
  forwardCookies(res, resHeaders);
  const body = (await res.json()) as { backupCodes: string[] };

  await revokeAllTrustedDevices(deps.trustedDevices, userId, userId);

  deps.events.emit('identity.2fa.backup_codes_regenerated', {
    userId,
    playerId: await deps.identityReader.getPlayerIdByUserIdSafe(userId),
    stepUpMethod,
    ip,
    userAgent,
  });
  return { backupCodes: body.backupCodes };
}
