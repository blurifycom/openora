import type { User, ClientMeta } from '@openora/core/contracts';
import type { SessionItem } from '../../contract/index.js';
import type { Session } from '../../schema/index.js';
import { describeDevice } from '../device/describe-device.js';

export function toSessionItem(row: Session, currentSessionId?: Session['id']): SessionItem {
  const { label, browser, os } = describeDevice(row.userAgent);
  return {
    id: row.id,
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
    ipAddress: row.ipAddress,
    userAgent: row.userAgent,
    deviceLabel: label,
    browser,
    os,
    current: row.id === currentSessionId,
  };
}

export function sessionsRevoked({
  userId,
  actorId,
  meta,
}: {
  userId: User['id'];
  actorId: User['id'] | undefined;
  meta: ClientMeta | undefined;
}) {
  return {
    userId,
    reason: 'sessions_revoked' as const,
    actorId: actorId ?? null,
    ip: meta?.ip ?? null,
    userAgent: meta?.userAgent ?? null,
  };
}
