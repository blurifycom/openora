import { ORPCError } from '@orpc/server';
import { eq } from 'drizzle-orm';
import type { SetRequireTwoFactorOnLoginInput, SecurityControls } from '@openora/core/contracts';
import type { NodeHeaders } from '@openora/core/server';
import { user } from '../../schema/index.js';
import type { IdentityDeps } from '../shared/deps.js';
import { revokeAllTrustedDevices } from '../device/revoke-all-trusted-devices.js';
import { assertPlayerPreferenceCaller } from './assert-player-preference-caller.js';
import { securityControlsFor } from './read-security-controls.js';

export async function setRequireTwoFactorOnLogin(
  deps: IdentityDeps,
  input: SetRequireTwoFactorOnLoginInput,
  reqHeaders: NodeHeaders,
): Promise<SecurityControls> {
  const { userId, ip, userAgent } = await assertPlayerPreferenceCaller(
    deps,
    reqHeaders,
    'identity.security.require_two_factor',
  );
  const before = await securityControlsFor(deps, userId);
  if (input.enabled && !before.twoFactorEnabled) {
    throw new ORPCError('UNPROCESSABLE_CONTENT', {
      message: 'Enable two-factor authentication before requiring it on every login.',
    });
  }
  if (before.requireTwoFactorOnLogin === input.enabled) {
    return before;
  }
  await deps.drizzle.db
    .update(user)
    .set({ requireTwoFactorOnLogin: input.enabled })
    .where(eq(user.id, userId));
  if (input.enabled) {
    await revokeAllTrustedDevices(deps.trustedDevices, userId, userId);
  }
  deps.events.emit('identity.security.require_two_factor.updated', {
    userId,
    playerId: await deps.identityReader.getPlayerIdByUserIdSafe(userId),
    previousEnabled: before.requireTwoFactorOnLogin,
    enabled: input.enabled,
    ip,
    userAgent,
  });
  return securityControlsFor(deps, userId);
}
