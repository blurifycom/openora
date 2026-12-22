import { ORPCError } from '@orpc/server';
import type { User, SecurityControls } from '@openora/core/contracts';
import type { NodeHeaders } from '@openora/core/server';
import { nodeHeadersToHeaders } from '../../../shared/headers-mapper.js';
import { getSecurityControls } from './get-security-controls.js';
import { currentUserId } from '../shared/current-user-id.js';
import type { IdentityDeps } from '../shared/deps.js';
import { UserNotFoundError } from '../shared/shared.errors.js';
import { getTrustedDeviceDays } from '../device/get-trusted-device-days.js';

export async function securityControlsFor(
  deps: IdentityDeps,
  userId: User['id'],
): Promise<SecurityControls> {
  const controls = await getSecurityControls(
    deps.drizzle,
    userId,
    getTrustedDeviceDays(deps.trustedDevices),
  );
  if (!controls) {
    throw new UserNotFoundError(userId);
  }
  return controls;
}

export async function readSecurityControls(
  deps: IdentityDeps,
  reqHeaders: NodeHeaders,
): Promise<SecurityControls> {
  const userId = await currentUserId(deps, nodeHeadersToHeaders(reqHeaders));
  if (!userId) {
    throw new ORPCError('UNAUTHORIZED', { message: 'Not signed in.' });
  }
  return securityControlsFor(deps, userId);
}
