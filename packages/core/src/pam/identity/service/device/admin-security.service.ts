import { ORPCError } from '@orpc/server';
import { eq, sql, and, gt } from 'drizzle-orm';
import {
  MINUTE_MS,
  type IdentityReader,
  type AdminSecurityConfig,
  type GeoIpAdapter,
  type MailDispatchPort,
  type AdminSecurityPolicy,
  type AdminSessionContext,
  AuthGuardReasonSchema,
  type User,
  type ClientMeta,
} from '@openora/core/contracts';
import { createLogger, DrizzleService, type Auth, type EventBus } from '@openora/core/server';
import type { AdminSecurityStatus, TrustedDeviceItem } from '../../contract/index.js';
import {
  user,
  session,
  type Session,
  type AdminTrustedDevice,
  twoFactor,
} from '../../schema/index.js';
import { countRemainingBackupCodes } from '../two-factor/count-remaining-backup-codes.js';
import { isSameDevice } from './device-hash.js';
import { isSuspiciousIpChange } from './is-suspicious-ip-change.js';
import { revokeAllSessions } from '../session/revoke-all-sessions.js';
import { revokeSession } from '../session/revoke-session.js';
import type { SessionDeps } from '../session/session.types.js';
import { UserNotFoundError } from '../shared/shared.errors.js';
import { SelfTwoFactorResetError, TwoFactorNotEnabledError } from './device.errors.js';
import type { TrustedDeviceDeps } from './device.types.js';
import { isTrustedDevice as hasTrustedDevice } from './is-trusted-device.js';
import { listTrustedDevices as readTrustedDevices } from './list-trusted-devices.js';
import { revokeAllTrustedDevices } from './revoke-all-trusted-devices.js';
import { revokeTrustForDevice } from './revoke-trust-for-device.js';
import { revokeTrustedDevice as removeTrustedDevice } from './revoke-trusted-device.js';

const logger = createLogger('admin-security');

const LAST_SEEN_THROTTLE_MS = 5 * MINUTE_MS;

export type AdminSecurityServiceDeps = {
  drizzle: DrizzleService;
  auth: Auth;
  events: EventBus;
  sessions: SessionDeps;
  trustedDevices: TrustedDeviceDeps;
  identityReader: IdentityReader;
  config: AdminSecurityConfig;
  geoIp?: GeoIpAdapter | undefined;
  mailDispatch: MailDispatchPort;
};

type TrustedDeviceRevocation = {
  userId: User['id'];
  deviceId: AdminTrustedDevice['id'];
  actorId: User['id'];
  meta?: ClientMeta | undefined;
  keepSessionId?: Session['id'] | undefined;
};

type AdminSecurityServiceContext = {
  drizzle: DrizzleService;
  auth: Auth;
  events: EventBus;
  sessions: SessionDeps;
  trustedDevices: TrustedDeviceDeps;
  identityReader: IdentityReader;
  config: AdminSecurityConfig;
  geoIp?: GeoIpAdapter | undefined;
  mailDispatch: MailDispatchPort;
};

async function assertEnrolled(
  deps: AdminSecurityServiceContext,
  { userId, ip, userAgent }: AdminSessionContext,
): Promise<void> {
  if (!deps.config.requireTwoFactor) {
    return;
  }
  const [row] = await deps.drizzle.db
    .select({ twoFactorEnabled: user.twoFactorEnabled })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);

  if (row?.twoFactorEnabled === true) {
    return;
  }

  deps.events.emit('identity.2fa.enrollment_blocked', { userId, ip, userAgent });
  throw new ORPCError('FORBIDDEN', {
    message: 'Two-factor authentication must be configured before using the back office',
    data: { reason: AuthGuardReasonSchema.enum.two_factor_required },
  });
}

async function assertSessionIntact(
  deps: AdminSecurityServiceContext,
  { userId, sessionId, ip, userAgent }: AdminSessionContext,
): Promise<void> {
  if (!deps.config.bindSessionToDevice || !sessionId) {
    return;
  }
  const [row] = await deps.drizzle.db
    .select({
      ipAddress: session.ipAddress,
      userAgent: session.userAgent,
      lastSeenAt: session.lastSeenAt,
      live: sql<boolean>`${session.expiresAt} > now()`,
    })
    .from(session)
    .where(and(eq(session.id, sessionId), eq(session.userId, userId)))
    .limit(1);

  if (!row?.live) {
    throw new ORPCError('UNAUTHORIZED', {
      message: 'Authentication required',
      data: { reason: AuthGuardReasonSchema.enum.authentication_required },
    });
  }

  if (!isSameDevice(row.userAgent, userAgent)) {
    await endCompromisedSession(deps, { userId, sessionId, ip, userAgent }, 'user_agent');
  }

  if (await hasSuspiciousIpChange(deps, row.ipAddress, ip)) {
    await endCompromisedSession(deps, { userId, sessionId, ip, userAgent }, 'ip');
  }

  await touchLastSeen(deps, sessionId, row.lastSeenAt);
}

async function hasSuspiciousIpChange(
  deps: AdminSecurityServiceContext,
  sessionIp: string | null,
  requestIp: string | null,
): Promise<boolean> {
  const policy = deps.config.ipChangePolicy;
  if (policy === 'off' || !sessionIp || !requestIp || sessionIp === requestIp) {
    return false;
  }
  if (policy === 'any') {
    return true;
  }
  if (!deps.geoIp) {
    return false;
  }
  const [sessionCountry, requestCountry] = await Promise.all([
    lookupCountry(deps, sessionIp),
    lookupCountry(deps, requestIp),
  ]);
  return isSuspiciousIpChange({
    policy,
    sessionIp,
    requestIp,
    sessionCountry,
    requestCountry,
  });
}

async function lookupCountry(
  deps: AdminSecurityServiceContext,
  ipAddress: string,
): Promise<string | null> {
  try {
    return (await deps.geoIp?.lookup(ipAddress))?.countryCode ?? null;
  } catch (error) {
    logger.warn(`geo-ip lookup failed for a session check: ${String(error)}`);
    return null;
  }
}

async function endCompromisedSession(
  deps: AdminSecurityServiceContext,
  { userId, sessionId, ip, userAgent }: AdminSessionContext & { sessionId: Session['id'] },
  mismatch: 'user_agent' | 'ip',
): Promise<never> {
  await revokeSession(deps.sessions, { userId, id: sessionId, meta: { ip, userAgent } });
  await revokeTrustForDevice(deps.trustedDevices, userId, userAgent, undefined);
  deps.events.emit('identity.session.fingerprint_mismatch', {
    userId,
    playerId: await deps.identityReader.getPlayerIdByUserIdSafe(userId),
    sessionId,
    mismatch,
    ip,
    userAgent,
  });
  throw new ORPCError('UNAUTHORIZED', {
    message: 'Session ended because the device or network changed',
    data: { reason: AuthGuardReasonSchema.enum.session_fingerprint_mismatch },
  });
}

async function touchLastSeen(
  deps: AdminSecurityServiceContext,
  sessionId: Session['id'],
  lastSeenAt: Date | null,
): Promise<void> {
  if (lastSeenAt && Date.now() - lastSeenAt.getTime() < LAST_SEEN_THROTTLE_MS) {
    return;
  }
  await deps.drizzle.db
    .update(session)
    .set({ lastSeenAt: sql`now()` })
    .where(eq(session.id, sessionId));
}

async function status(
  deps: AdminSecurityServiceContext,
  userId: User['id'],
  userAgent: string | null,
): Promise<AdminSecurityStatus> {
  const [row] = await deps.drizzle.db
    .select({
      twoFactorEnabled: user.twoFactorEnabled,
      twoFactorLockoutUntil: user.twoFactorLockoutUntil,
    })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);

  const twoFactorEnabled = row?.twoFactorEnabled === true;
  const devices = await readTrustedDevices(deps.trustedDevices, userId, userAgent);
  const currentDevice = devices.find((device) => device.isCurrent);
  const lockedUntil = row?.twoFactorLockoutUntil ?? null;

  return {
    twoFactorEnabled,
    backupCodesRemaining: twoFactorEnabled
      ? await countRemainingBackupCodes(deps.auth, userId)
      : null,
    enrollmentRequired: deps.config.requireTwoFactor && !twoFactorEnabled,
    trustedDeviceDays: deps.config.trustedDeviceDays,
    trustedDeviceUntil: currentDevice?.expiresAt ?? null,
    lockedUntil: lockedUntil ? lockedUntil.toISOString() : null,
  };
}

function listTrustedDevices(
  deps: AdminSecurityServiceContext,
  userId: User['id'],
  userAgent: string | null,
): Promise<TrustedDeviceItem[]> {
  return readTrustedDevices(deps.trustedDevices, userId, userAgent);
}

async function revokeTrustedDevice(
  deps: AdminSecurityServiceContext,
  { keepSessionId, ...revocation }: TrustedDeviceRevocation,
) {
  const { userAgent } = await removeTrustedDevice(deps.trustedDevices, revocation);
  const { userId, actorId, meta } = revocation;
  await endSessionsOnDevice(deps, { userId, userAgent, actorId, meta, keepSessionId });
  return { success: true as const };
}

async function endSessionsOnDevice(
  deps: AdminSecurityServiceContext,
  {
    userId,
    userAgent,
    actorId,
    meta,
    keepSessionId,
  }: Omit<TrustedDeviceRevocation, 'deviceId'> & { userAgent: string | null },
): Promise<void> {
  const active = await deps.drizzle.db
    .select({ id: session.id, userAgent: session.userAgent })
    .from(session)
    .where(and(eq(session.userId, userId), gt(session.expiresAt, sql`now()`)));

  for (const row of active) {
    if (row.id !== keepSessionId && isSameDevice(row.userAgent, userAgent)) {
      await revokeSession(deps.sessions, { userId, id: row.id, actorId, meta });
    }
  }
}

async function resetTwoFactor(
  deps: AdminSecurityServiceContext,
  userId: User['id'],
  actorId: User['id'],
  reason: string,
  meta?: ClientMeta,
) {
  if (userId === actorId) {
    throw new SelfTwoFactorResetError();
  }
  await clearTwoFactor(deps, { userId, actorId, reason, meta, forPlayer: false });
  return { success: true as const };
}

async function resetPlayerTwoFactor(
  deps: AdminSecurityServiceContext,
  userId: User['id'],
  actorId: User['id'],
  reason: string,
  meta?: ClientMeta,
) {
  const { clearedEnrolmentId } = await clearTwoFactor(deps, {
    userId,
    actorId,
    reason,
    meta,
    forPlayer: true,
  });

  try {
    await deps.mailDispatch.toUser({
      userId,
      template: { key: 'twoFactorReset', data: { occurredAt: new Date().toISOString() } },
      idempotencyKey: `two-factor-reset:${clearedEnrolmentId ?? userId}`,
    });
  } catch (err) {
    logger.error({ err, userId }, 'two-factor reset notice enqueue failed');
  }
  return { success: true as const };
}

async function clearTwoFactor(
  deps: AdminSecurityServiceContext,
  {
    userId,
    actorId,
    reason,
    meta,
    forPlayer,
  }: {
    userId: User['id'];
    actorId: User['id'];
    reason: string;
    meta: ClientMeta | undefined;
    forPlayer: boolean;
  },
): Promise<{ clearedEnrolmentId: string | null }> {
  const clearedEnrolmentId = await deps.drizzle.db.transaction(async (tx) => {
    const [account] = await tx
      .select({ role: user.role, twoFactorEnabled: user.twoFactorEnabled })
      .from(user)
      .where(eq(user.id, userId))
      .for('update')
      .limit(1);
    if (!account || (forPlayer && account.role !== 'player')) {
      throw new UserNotFoundError(userId);
    }
    if (forPlayer && !account.twoFactorEnabled) {
      throw new TwoFactorNotEnabledError();
    }

    const [cleared] = await tx
      .delete(twoFactor)
      .where(eq(twoFactor.userId, userId))
      .returning({ id: twoFactor.id });
    await tx
      .update(user)
      .set({
        twoFactorEnabled: false,
        twoFactorMethod: null,
        failedTwoFactorAttempts: 0,
        twoFactorLockoutUntil: null,
        ...(forPlayer ? { twoFactorSetupPending: true } : { requireTwoFactorOnLogin: false }),
      })
      .where(eq(user.id, userId));
    return cleared?.id ?? null;
  });

  deps.events.emit('identity.2fa.reset', {
    userId,
    playerId: await deps.identityReader.getPlayerIdByUserIdSafe(userId),
    actorId,
    reason,
    ip: meta?.ip ?? null,
    userAgent: meta?.userAgent ?? null,
  });

  await revokeAllTrustedDevices(deps.trustedDevices, userId, actorId);
  await revokeAllSessions(deps.sessions, userId, actorId, meta);
  return { clearedEnrolmentId };
}

function isTrustedDevice(
  deps: AdminSecurityServiceContext,
  userId: User['id'],
  userAgent: string | null,
): Promise<boolean> {
  return hasTrustedDevice(deps.trustedDevices, userId, userAgent);
}

export function createAdminSecurityService({
  drizzle,
  auth,
  events,
  sessions,
  trustedDevices,
  identityReader,
  config,
  geoIp,
  mailDispatch,
}: AdminSecurityServiceDeps) {
  if (config.bindSessionToDevice && config.ipChangePolicy === 'country' && !geoIp) {
    logger.warn(
      'adminSecurity.ipChangePolicy is "country" but no GEO_IP_ADAPTER is bound - ' +
        'IP changes will not end a session. Bind a geo-ip adapter or set the policy explicitly.',
    );
  }
  const deps: AdminSecurityServiceContext = {
    mailDispatch,
    drizzle,
    auth,
    events,
    sessions,
    trustedDevices,
    identityReader,
    config,
    geoIp,
  };
  return {
    assertEnrolled: (input: AdminSessionContext) => assertEnrolled(deps, input),
    assertSessionIntact: (input: AdminSessionContext) => assertSessionIntact(deps, input),
    status: (userId: User['id'], userAgent: string | null) => status(deps, userId, userAgent),
    listTrustedDevices: (userId: User['id'], userAgent: string | null) =>
      listTrustedDevices(deps, userId, userAgent),
    revokeTrustedDevice: (input: TrustedDeviceRevocation) => revokeTrustedDevice(deps, input),
    resetTwoFactor: (userId: User['id'], actorId: User['id'], reason: string, meta?: ClientMeta) =>
      resetTwoFactor(deps, userId, actorId, reason, meta),
    resetPlayerTwoFactor: (
      userId: User['id'],
      actorId: User['id'],
      reason: string,
      meta?: ClientMeta,
    ) => resetPlayerTwoFactor(deps, userId, actorId, reason, meta),
    isTrustedDevice: (userId: User['id'], userAgent: string | null) =>
      isTrustedDevice(deps, userId, userAgent),
  } satisfies AdminSecurityPolicy & Record<string, unknown>;
}

export type AdminSecurityService = ReturnType<typeof createAdminSecurityService>;
