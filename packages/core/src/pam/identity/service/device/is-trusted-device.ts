import { and, eq, isNull, gt, sql } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { adminTrustedDevice } from '../../schema/index.js';
import { deviceHash } from './device-hash.js';
import type { TrustedDeviceDeps } from './device.types.js';

export async function isTrustedDevice(
  deps: TrustedDeviceDeps,
  userId: User['id'],
  userAgent: string | null,
): Promise<boolean> {
  const [row] = await deps.drizzle.db
    .select({ id: adminTrustedDevice.id })
    .from(adminTrustedDevice)
    .where(activeDeviceWhere(userId, deviceHash(userAgent)))
    .limit(1);
  return row !== undefined;
}

export function activeDeviceWhere(userId: User['id'], hash: string) {
  return and(
    eq(adminTrustedDevice.userId, userId),
    eq(adminTrustedDevice.deviceHash, hash),
    isNull(adminTrustedDevice.revokedAt),
    gt(adminTrustedDevice.expiresAt, sql`now()`),
  );
}
