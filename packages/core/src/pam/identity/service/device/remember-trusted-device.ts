import { sql } from 'drizzle-orm';
import type { User, ClientMeta } from '@openora/core/contracts';
import { adminTrustedDevice } from '../../schema/index.js';
import { deviceHash } from './device-hash.js';
import { describeDevice } from './describe-device.js';
import { trustedDeviceExpiry } from './trusted-device-expiry.js';
import type { TrustedDeviceDeps } from './device.types.js';

export async function rememberTrustedDevice(
  deps: TrustedDeviceDeps,
  userId: User['id'],
  meta: ClientMeta,
): Promise<{ id: string; expiresAt: Date } | null> {
  if (deps.trustedDeviceDays <= 0) {
    return null;
  }
  const hash = deviceHash(meta.userAgent);
  const { label } = describeDevice(meta.userAgent);
  const expiresAt = trustedDeviceExpiry(deps.trustedDeviceDays);
  const [row] = await deps.drizzle.db
    .insert(adminTrustedDevice)
    .values({
      userId,
      deviceHash: hash,
      label,
      ipAddress: meta.ip ?? null,
      userAgent: meta.userAgent ?? null,
      expiresAt,
    })
    .onConflictDoUpdate({
      target: [adminTrustedDevice.userId, adminTrustedDevice.deviceHash],
      set: {
        label,
        ipAddress: meta.ip ?? null,
        userAgent: meta.userAgent ?? null,
        expiresAt,
        lastUsedAt: sql`now()`,
        revokedAt: null,
        revokedBy: null,
      },
    })
    .returning({ id: adminTrustedDevice.id, expiresAt: adminTrustedDevice.expiresAt });

  if (!row) {
    return null;
  }
  deps.events.emit('identity.trusted_device.added', {
    userId,
    playerId: await deps.identityReader.getPlayerIdByUserIdSafe(userId),
    deviceId: row.id,
    label,
    expiresAt: row.expiresAt.toISOString(),
    ip: meta.ip ?? null,
    userAgent: meta.userAgent ?? null,
  });
  return row;
}
