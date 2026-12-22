import { ORPCError } from '@orpc/server';
import { eq } from 'drizzle-orm';
import type { SetLoginWithdrawalAlertsInput, SecurityControls } from '@openora/core/contracts';
import type { NodeHeaders } from '@openora/core/server';
import { user } from '../../schema/index.js';
import type { IdentityDeps } from '../shared/deps.js';
import { assertPlayerPreferenceCaller } from './assert-player-preference-caller.js';
import { securityControlsFor } from './read-security-controls.js';

export async function setLoginWithdrawalAlerts(
  deps: IdentityDeps,
  input: SetLoginWithdrawalAlertsInput,
  reqHeaders: NodeHeaders,
): Promise<SecurityControls> {
  const { userId, ip, userAgent } = await assertPlayerPreferenceCaller(
    deps,
    reqHeaders,
    'identity.security.login_withdrawal_alerts',
  );
  const before = await securityControlsFor(deps, userId);
  if (input.enabled && !before.emailVerified) {
    throw new ORPCError('UNPROCESSABLE_CONTENT', {
      message: 'Verify your email before enabling security alerts.',
    });
  }
  if (before.loginWithdrawalAlertsEnabled === input.enabled) {
    return before;
  }
  await deps.drizzle.db
    .update(user)
    .set({ loginWithdrawalAlertsEnabled: input.enabled })
    .where(eq(user.id, userId));
  deps.events.emit('identity.security.login_withdrawal_alerts.updated', {
    userId,
    playerId: await deps.identityReader.getPlayerIdByUserIdSafe(userId),
    previousEnabled: before.loginWithdrawalAlertsEnabled,
    enabled: input.enabled,
    ip,
    userAgent,
  });
  return { ...before, loginWithdrawalAlertsEnabled: input.enabled };
}
