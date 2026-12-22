import { sql } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { adminTrustedDevice } from '../../schema/index.js';
import { deviceHash } from './device-hash.js';
import type { TrustedDeviceDeps } from './device.types.js';
import { activeDeviceWhere } from './is-trusted-device.js';

export async function revokeTrustForDevice(
  deps: TrustedDeviceDeps,
  userId: User['id'],
  userAgent: string | null,
  actorId?: User['id'],
): Promise<void> {
  const revoked = await deps.drizzle.db
    .update(adminTrustedDevice)
    .set({ revokedAt: sql`now()`, revokedBy: actorId ?? null })
    .where(activeDeviceWhere(userId, deviceHash(userAgent)))
    .returning({ id: adminTrustedDevice.id });

  const playerId =
    revoked.length > 0 ? await deps.identityReader.getPlayerIdByUserIdSafe(userId) : null;
  for (const row of revoked) {
    deps.events.emit('identity.trusted_device.revoked', {
      userId,
      playerId,
      deviceId: row.id,
      actorId,
      ip: null,
      userAgent,
    });
  }
}
