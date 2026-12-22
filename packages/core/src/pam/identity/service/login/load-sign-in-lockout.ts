import { eq } from 'drizzle-orm';
import { user } from '../../schema/index.js';
import type { IdentityDeps } from '../shared/deps.js';
import { clearLockout, CLEARED_LOCKOUT, OPEN_LOCKOUT, resetLockoutTier } from './clear-lockout.js';
import { hasFailedLoginWindowExpired } from './compute-lockout-tier.js';
import { createAccountLockedError } from './login.errors.js';
import {
  CLEARED_LOGIN_SHADOW,
  type FakeLoginShadow,
  loginShadowGet,
  loginShadowKey,
} from './login-shadow-key.js';

export type LoginAccount = Pick<
  typeof user.$inferSelect,
  | 'id'
  | 'email'
  | 'isActive'
  | 'failedLoginAttempts'
  | 'lockoutUntil'
  | 'lockoutCount'
  | 'lastLockoutAt'
  | 'lastFailedLoginAt'
  | 'role'
  | 'rgBlocked'
  | 'rgBlockedUntil'
  | 'requireTwoFactorOnLogin'
>;

export type SignInLockout = {
  account: LoginAccount | undefined;
  accountLockout: boolean;
  shadowLockout: boolean;
  isAccountLockHeld: boolean;
  shadow: FakeLoginShadow | undefined;
};

export async function loadSignInLockout(
  deps: IdentityDeps,
  {
    email,
    byUsername,
    throttleKey,
  }: { email: string | undefined; byUsername: boolean; throttleKey: string },
): Promise<SignInLockout> {
  const found = await findLoginAccount(deps, email);
  const bypassForAdmins = deps.options?.lockout?.bypassForAdmins ?? false;
  const lockoutEnabled =
    (deps.options?.lockout?.enabled ?? true) && !(found?.role === 'admin' && bypassForAdmins);
  const shadowLockout = lockoutEnabled && (byUsername || !found);
  const nowMs = Date.now();
  const { account, isAccountLockHeld } = lockoutEnabled
    ? await expireAccountLockout(deps, found, { byUsername, nowMs })
    : { account: found, isAccountLockHeld: false };
  const shadow = shadowLockout ? await readOpenLoginShadow(deps, throttleKey, nowMs) : undefined;
  return {
    account,
    accountLockout: lockoutEnabled && !byUsername,
    shadowLockout,
    isAccountLockHeld,
    shadow,
  };
}

async function findLoginAccount(
  deps: IdentityDeps,
  email: string | undefined,
): Promise<LoginAccount | undefined> {
  const [row] = await deps.drizzle.db
    .select({
      id: user.id,
      email: user.email,
      isActive: user.isActive,
      failedLoginAttempts: user.failedLoginAttempts,
      lockoutUntil: user.lockoutUntil,
      lockoutCount: user.lockoutCount,
      lastLockoutAt: user.lastLockoutAt,
      lastFailedLoginAt: user.lastFailedLoginAt,
      role: user.role,
      rgBlocked: user.rgBlocked,
      rgBlockedUntil: user.rgBlockedUntil,
      requireTwoFactorOnLogin: user.requireTwoFactorOnLogin,
    })
    .from(user)
    .where(eq(user.email, email ?? ''))
    .limit(1);
  return row;
}

async function expireAccountLockout(
  deps: IdentityDeps,
  found: LoginAccount | undefined,
  { byUsername, nowMs }: { byUsername: boolean; nowMs: number },
) {
  let account = found;
  let isAccountLockHeld = false;
  if (account?.lockoutUntil) {
    isAccountLockHeld = new Date(account.lockoutUntil) > new Date(nowMs);
    if (isAccountLockHeld && !byUsername) {
      throw createAccountLockedError(new Date(account.lockoutUntil));
    }
  }
  if (account?.lockoutUntil && !isAccountLockHeld) {
    await clearLockout(deps, account.id);
    account = { ...account, ...OPEN_LOCKOUT };
  }
  if (
    account &&
    !isAccountLockHeld &&
    hasFailedLoginWindowExpired(account.lastFailedLoginAt, account.lastLockoutAt, nowMs)
  ) {
    await resetLockoutTier(deps, account.id);
    account = { ...account, ...CLEARED_LOCKOUT };
  }
  return { account, isAccountLockHeld };
}

async function readOpenLoginShadow(deps: IdentityDeps, throttleKey: string, nowMs: number) {
  let shadow = await loginShadowGet(deps, loginShadowKey(throttleKey));
  if (
    shadow?.lastFailedLoginAt &&
    hasFailedLoginWindowExpired(new Date(shadow.lastFailedLoginAt), null, nowMs)
  ) {
    shadow = CLEARED_LOGIN_SHADOW;
  }
  if (!shadow?.lockoutUntil) {
    return shadow;
  }
  if (new Date(shadow.lockoutUntil) > new Date()) {
    throw createAccountLockedError(new Date(shadow.lockoutUntil));
  }
  return { ...shadow, failedAttempts: 0, lockoutUntil: null };
}
