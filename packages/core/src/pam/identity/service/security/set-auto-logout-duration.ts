import { eq } from 'drizzle-orm';
import type { SetAutoLogoutInput, SecurityControls } from '@openora/core/contracts';
import type { NodeHeaders } from '@openora/core/server';
import { user } from '../../schema/index.js';
import type { IdentityDeps } from '../shared/deps.js';
import { assertPlayerPreferenceCaller } from './assert-player-preference-caller.js';
import { securityControlsFor } from './read-security-controls.js';

export async function setAutoLogoutDuration(
  deps: IdentityDeps,
  input: SetAutoLogoutInput,
  reqHeaders: NodeHeaders,
): Promise<SecurityControls> {
  const { userId, ip, userAgent } = await assertPlayerPreferenceCaller(
    deps,
    reqHeaders,
    'identity.security.auto_logout',
  );
  const before = await securityControlsFor(deps, userId);
  if (before.autoLogoutDuration === input.duration) {
    return before;
  }
  await deps.drizzle.db
    .update(user)
    .set({ autoLogoutDuration: input.duration })
    .where(eq(user.id, userId));
  deps.events.emit('identity.security.auto_logout.updated', {
    userId,
    playerId: await deps.identityReader.getPlayerIdByUserIdSafe(userId),
    previousDuration: before.autoLogoutDuration,
    duration: input.duration,
    ip,
    userAgent,
  });
  return { ...before, autoLogoutDuration: input.duration };
}
