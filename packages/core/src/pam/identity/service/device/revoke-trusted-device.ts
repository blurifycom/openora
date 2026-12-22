import { sql, and, eq, isNull } from 'drizzle-orm';
import type { User, ClientMeta } from '@openora/core/contracts';
import { type AdminTrustedDevice, adminTrustedDevice } from '../../schema/index.js';
import { TrustedDeviceNotFoundError } from './device.errors.js';
import type { TrustedDeviceDeps } from './device.types.js';

export async function revokeTrustedDevice(
  deps: TrustedDeviceDeps,
  {
    userId,
    deviceId,
    actorId,
    meta,
  }: {
    userId: User['id'];
    deviceId: AdminTrustedDevice['id'];
    actorId: User['id'];
    meta?: ClientMeta | undefined;
  },
): Promise<{ success: true; userAgent: string | null }> {
  const revoked = await deps.drizzle.db
    .update(adminTrustedDevice)
    .set({ revokedAt: sql`now()`, revokedBy: actorId })
    .where(
      and(
        eq(adminTrustedDevice.id, deviceId),
        eq(adminTrustedDevice.userId, userId),
        isNull(adminTrustedDevice.revokedAt),
      ),
    )
    .returning({ id: adminTrustedDevice.id, userAgent: adminTrustedDevice.userAgent });

  const [row] = revoked;
  if (!row) {
    throw new TrustedDeviceNotFoundError(deviceId);
  }

  deps.events.emit('identity.trusted_device.revoked', {
    userId,
    playerId: await deps.identityReader.getPlayerIdByUserIdSafe(userId),
    deviceId,
    actorId,
    ip: meta?.ip ?? null,
    userAgent: meta?.userAgent ?? null,
  });
  return { success: true, userAgent: row.userAgent };
}
