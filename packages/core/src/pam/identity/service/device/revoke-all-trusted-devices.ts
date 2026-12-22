import { sql, and, eq, isNull, gt } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { adminTrustedDevice } from '../../schema/index.js';
import type { TrustedDeviceDeps } from './device.types.js';

export async function revokeAllTrustedDevices(
  deps: TrustedDeviceDeps,
  userId: User['id'],
  actorId: User['id'],
): Promise<void> {
  const revoked = await deps.drizzle.db
    .update(adminTrustedDevice)
    .set({ revokedAt: sql`now()`, revokedBy: actorId })
    .where(
      and(
        eq(adminTrustedDevice.userId, userId),
        isNull(adminTrustedDevice.revokedAt),
        gt(adminTrustedDevice.expiresAt, sql`now()`),
      ),
    )
    .returning({ id: adminTrustedDevice.id, userAgent: adminTrustedDevice.userAgent });

  const playerId =
    revoked.length > 0 ? await deps.identityReader.getPlayerIdByUserIdSafe(userId) : null;
  for (const row of revoked) {
    deps.events.emit('identity.trusted_device.revoked', {
      userId,
      playerId,
      deviceId: row.id,
      actorId,
      ip: null,
      userAgent: row.userAgent,
    });
  }
}
