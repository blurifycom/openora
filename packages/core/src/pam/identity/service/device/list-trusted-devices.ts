import { and, eq, isNull, desc } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { adminTrustedDevice } from '../../schema/index.js';
import { deviceHash } from './device-hash.js';
import { describeDevice } from './describe-device.js';
import type { TrustedDeviceDeps, TrustedDeviceItem } from './device.types.js';

export async function listTrustedDevices(
  deps: TrustedDeviceDeps,
  userId: User['id'],
  currentUserAgent: string | null,
): Promise<TrustedDeviceItem[]> {
  const currentHash = deviceHash(currentUserAgent);
  const rows = await deps.drizzle.db
    .select()
    .from(adminTrustedDevice)
    .where(and(eq(adminTrustedDevice.userId, userId), isNull(adminTrustedDevice.revokedAt)))
    .orderBy(desc(adminTrustedDevice.lastUsedAt));

  return rows.map((row): TrustedDeviceItem => {
    const { browser, os } = describeDevice(row.userAgent);
    return {
      id: row.id,
      label: row.label,
      ipAddress: row.ipAddress,
      browser,
      os,
      lastUsedAt: row.lastUsedAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      isCurrent: row.deviceHash === currentHash,
    };
  });
}
