import { ORPCError } from '@orpc/server';
import { eq } from 'drizzle-orm';
import { timingSafeEqual } from 'node:crypto';
import {
  MINUTE_MS,
  type RateLimiterAdapter,
  type IdentityReader,
  type MailDispatchPort,
  type WithdrawalSecurity,
  type User,
  type SecurityControls,
  type ClientMeta,
  type SetWithdrawalPinInput,
  makeRateLimitKey,
  RATE_LIMIT_KEYS,
  type RemoveWithdrawalPinInput,
  type WithdrawalPinVerdict,
} from '@openora/core/contracts';
import {
  createLogger,
  type DrizzleService,
  type EventBus,
  type Auth,
  type NodeHeaders,
  assertRateLimit,
} from '@openora/core/server';
import { nodeHeadersToHeaders } from '../../../shared/headers-mapper.js';
import { user } from '../../schema/index.js';
import { getSecurityControls } from './get-security-controls.js';
import { assertFreshReauthentication } from '../two-factor/assert-fresh-reauthentication.js';
import type { TwoFactorLockoutDeps } from '../two-factor/two-factor.types.js';
import { hashWithdrawalPin } from './hash-withdrawal-pin.js';

const logger = createLogger('withdrawal-pin');

export const pinMatches = (candidate: string, stored: string): boolean =>
  candidate.length === stored.length &&
  timingSafeEqual(Buffer.from(candidate), Buffer.from(stored));

const WITHDRAWAL_PIN_MAX_FAILED_ATTEMPTS = 5;

const WITHDRAWAL_PIN_LOCK_MS = 30 * MINUTE_MS;

const WITHDRAWAL_PIN_RATE_LIMIT = {
  limit: 5,
  windowMs: 5 * MINUTE_MS,
  onUnavailable: 'deny',
} as const;

const WITHDRAWAL_ADDRESS_REAUTH_RATE_LIMIT = {
  limit: 10,
  windowMs: 5 * MINUTE_MS,
  onUnavailable: 'deny',
} as const;

export type WithdrawalPinServiceDeps = {
  drizzle: DrizzleService;
  events: EventBus;
  limiter: RateLimiterAdapter;
  auth: Auth;
  identityReader: IdentityReader;
  twoFactorLockout: TwoFactorLockoutDeps;
  mailDispatch?: MailDispatchPort | undefined;
  hmacSecret: string;
  trustedDeviceDays: number;
};

async function securityControlsFor(
  deps: WithdrawalPinServiceDeps,
  userId: User['id'],
): Promise<SecurityControls> {
  const controls = await getSecurityControls(deps.drizzle, userId, deps.trustedDeviceDays);
  if (!controls) {
    throw new ORPCError('UNAUTHORIZED', { message: 'Not signed in.' });
  }
  return controls;
}

async function loadCaller(deps: WithdrawalPinServiceDeps, userId: User['id']) {
  const [caller] = await deps.drizzle.db
    .select({
      role: user.role,
      twoFactorEnabled: user.twoFactorEnabled,
      withdrawalPinHash: user.withdrawalPinHash,
    })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  if (!caller) {
    throw new ORPCError('UNAUTHORIZED', { message: 'Not signed in.' });
  }
  return caller;
}

async function assertPlayer(
  deps: WithdrawalPinServiceDeps,
  {
    userId,
    role,
    action,
    meta,
  }: { userId: User['id']; role: string; action: 'set' | 'remove'; meta: ClientMeta },
) {
  if (role === 'player') {
    return;
  }
  deps.events.emit('identity.user.unauthorized_access', {
    userId,
    playerId: null,
    resource: 'identity.security.withdrawal_pin',
    action,
    role,
    ip: meta.ip,
    userAgent: meta.userAgent,
  });
  throw new ORPCError('FORBIDDEN', { message: 'Only players can manage a withdrawal PIN.' });
}

type PinChange<TInput> = {
  userId: User['id'];
  input: TInput;
  reqHeaders: NodeHeaders;
  meta: ClientMeta;
};

async function set(
  deps: WithdrawalPinServiceDeps,
  { userId, input, reqHeaders, meta }: PinChange<SetWithdrawalPinInput>,
): Promise<SecurityControls> {
  await assertRateLimit(
    deps.limiter,
    makeRateLimitKey(RATE_LIMIT_KEYS.WITHDRAWAL_PIN_MUTATION, userId),
    WITHDRAWAL_PIN_RATE_LIMIT,
  );
  const caller = await loadCaller(deps, userId);
  await assertPlayer(deps, { userId, role: caller.role, action: 'set', meta });
  await assertFreshReauthentication({
    drizzle: deps.drizzle,
    auth: deps.auth,
    twoFactorLockout: deps.twoFactorLockout,
    userId,
    headers: nodeHeadersToHeaders(reqHeaders),
    currentPassword: input.currentPassword,
    totpCode: input.totpCode,
    twoFactorEnabled: caller.twoFactorEnabled ?? false,
    meta,
  });

  const wasAlreadySet = caller.withdrawalPinHash !== null;
  await deps.drizzle.db
    .update(user)
    .set({
      withdrawalPinHash: hashWithdrawalPin(input.pin, deps.hmacSecret),
      withdrawalPinSetAt: new Date(),
      withdrawalPinFailedAttempts: 0,
    })
    .where(eq(user.id, userId));
  deps.events.emit('identity.security.withdrawal_pin.set', {
    userId,
    playerId: await deps.identityReader.getPlayerIdByUserIdSafe(userId),
    wasAlreadySet,
    ip: meta.ip,
    userAgent: meta.userAgent,
  });
  return securityControlsFor(deps, userId);
}

async function remove(
  deps: WithdrawalPinServiceDeps,
  { userId, input, reqHeaders, meta }: PinChange<RemoveWithdrawalPinInput>,
): Promise<SecurityControls> {
  await assertRateLimit(
    deps.limiter,
    makeRateLimitKey(RATE_LIMIT_KEYS.WITHDRAWAL_PIN_MUTATION, userId),
    WITHDRAWAL_PIN_RATE_LIMIT,
  );
  const caller = await loadCaller(deps, userId);
  await assertPlayer(deps, { userId, role: caller.role, action: 'remove', meta });
  await assertFreshReauthentication({
    drizzle: deps.drizzle,
    auth: deps.auth,
    twoFactorLockout: deps.twoFactorLockout,
    userId,
    headers: nodeHeadersToHeaders(reqHeaders),
    currentPassword: input.currentPassword,
    totpCode: input.totpCode,
    twoFactorEnabled: caller.twoFactorEnabled ?? false,
    meta,
  });

  if (caller.withdrawalPinHash === null) {
    return securityControlsFor(deps, userId);
  }
  await deps.drizzle.db
    .update(user)
    .set({
      withdrawalPinHash: null,
      withdrawalPinSetAt: null,
      withdrawalPinFailedAttempts: 0,
    })
    .where(eq(user.id, userId));
  deps.events.emit('identity.security.withdrawal_pin.removed', {
    userId,
    playerId: await deps.identityReader.getPlayerIdByUserIdSafe(userId),
    ip: meta.ip,
    userAgent: meta.userAgent,
  });
  return securityControlsFor(deps, userId);
}

async function assertReauthentication(
  deps: WithdrawalPinServiceDeps,
  {
    userId,
    headers,
    currentPassword,
    totpCode,
    meta,
  }: Parameters<WithdrawalSecurity['assertReauthentication']>[0],
): Promise<void> {
  await assertRateLimit(
    deps.limiter,
    makeRateLimitKey(RATE_LIMIT_KEYS.WITHDRAWAL_ADDRESS_REAUTH, userId),
    WITHDRAWAL_ADDRESS_REAUTH_RATE_LIMIT,
  );
  const caller = await loadCaller(deps, userId);
  await assertFreshReauthentication({
    drizzle: deps.drizzle,
    auth: deps.auth,
    twoFactorLockout: deps.twoFactorLockout,
    userId,
    headers: nodeHeadersToHeaders(headers),
    currentPassword,
    totpCode,
    twoFactorEnabled: caller.twoFactorEnabled ?? false,
    meta,
  });
}

async function pinLockedUntil(
  deps: WithdrawalPinServiceDeps,
  userId: User['id'],
): Promise<Date | null> {
  const [row] = await deps.drizzle.db
    .select({ lockedUntil: user.withdrawalPinLockedUntil })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  return row?.lockedUntil && row.lockedUntil.getTime() > Date.now() ? row.lockedUntil : null;
}

async function verifyPin(
  deps: WithdrawalPinServiceDeps,
  { userId, pin, meta }: Parameters<WithdrawalSecurity['verifyPin']>[0],
): Promise<WithdrawalPinVerdict> {
  const playerId = await deps.identityReader.getPlayerIdByUserIdSafe(userId);
  const { verdict, justLocked } = await deps.drizzle.db.transaction(async (txn) => {
    const settle = (v: WithdrawalPinVerdict, locked = false) => ({
      verdict: v,
      justLocked: locked,
    });
    const [row] = await txn
      .select({
        hash: user.withdrawalPinHash,
        attempts: user.withdrawalPinFailedAttempts,
        lockedUntil: user.withdrawalPinLockedUntil,
      })
      .from(user)
      .where(eq(user.id, userId))
      .for('update')
      .limit(1);
    if (!row) {
      return settle({ status: 'not_set' });
    }
    if (row.lockedUntil && row.lockedUntil.getTime() > Date.now()) {
      return settle({ status: 'locked', lockedUntil: row.lockedUntil });
    }
    if (row.hash === null) {
      return settle({ status: 'not_set' });
    }
    if (pin === undefined) {
      return settle({ status: 'missing' });
    }
    if (pinMatches(hashWithdrawalPin(pin, deps.hmacSecret), row.hash)) {
      if (row.attempts !== 0) {
        await txn.update(user).set({ withdrawalPinFailedAttempts: 0 }).where(eq(user.id, userId));
      }
      return settle({ status: 'ok' });
    }
    const attempts = row.attempts + 1;
    if (attempts < WITHDRAWAL_PIN_MAX_FAILED_ATTEMPTS) {
      await txn
        .update(user)
        .set({ withdrawalPinFailedAttempts: attempts })
        .where(eq(user.id, userId));
      return settle({
        status: 'incorrect',
        attemptsLeft: WITHDRAWAL_PIN_MAX_FAILED_ATTEMPTS - attempts,
      });
    }
    const lockedUntil = new Date(Date.now() + WITHDRAWAL_PIN_LOCK_MS);
    await txn
      .update(user)
      .set({ withdrawalPinFailedAttempts: 0, withdrawalPinLockedUntil: lockedUntil })
      .where(eq(user.id, userId));
    await deps.events.emitInTransaction(txn, 'identity.security.withdrawal_pin.locked', {
      userId,
      playerId,
      lockedUntil: lockedUntil.toISOString(),
      ip: meta?.ip ?? null,
      userAgent: meta?.userAgent ?? null,
    });
    return settle({ status: 'locked', lockedUntil }, true);
  });
  if (justLocked && verdict.status === 'locked') {
    await announceLock(deps, userId, verdict.lockedUntil);
  }
  return verdict;
}

async function announceLock(
  deps: WithdrawalPinServiceDeps,
  userId: User['id'],
  lockedUntil: Date,
): Promise<void> {
  try {
    await deps.mailDispatch?.toUser({
      userId,
      template: { key: 'withdrawalsLocked', data: { occurredAt: new Date().toISOString() } },
      idempotencyKey: `withdrawal-pin-locked:${userId}:${lockedUntil.getTime()}`,
    });
  } catch (err) {
    logger.error({ err, userId }, 'withdrawal lock notice enqueue failed');
  }
}

export function createWithdrawalPinService(deps: WithdrawalPinServiceDeps) {
  return {
    set: (
      userId: User['id'],
      input: SetWithdrawalPinInput,
      reqHeaders: NodeHeaders,
      meta: ClientMeta,
    ) => set(deps, { userId, input, reqHeaders, meta }),
    remove: (
      userId: User['id'],
      input: RemoveWithdrawalPinInput,
      reqHeaders: NodeHeaders,
      meta: ClientMeta,
    ) => remove(deps, { userId, input, reqHeaders, meta }),
    assertReauthentication: (input: Parameters<WithdrawalSecurity['assertReauthentication']>[0]) =>
      assertReauthentication(deps, input),
    pinLockedUntil: (userId: User['id']) => pinLockedUntil(deps, userId),
    verifyPin: (input: Parameters<WithdrawalSecurity['verifyPin']>[0]) => verifyPin(deps, input),
  } satisfies WithdrawalSecurity & Record<string, unknown>;
}

export type WithdrawalPinService = ReturnType<typeof createWithdrawalPinService>;
