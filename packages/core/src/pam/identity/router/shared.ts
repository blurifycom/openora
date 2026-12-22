import { ORPCError } from '@orpc/server';
import {
  type AdminGuard,
  type OssContext,
  getSessionId,
  implementContract,
  STAFF_ALLOWED_DURING_TWO_FACTOR_SETUP,
} from '@openora/core/server';
import { AuthGuardReasonSchema, type RealtimeTransport } from '@openora/core/contracts';
import { identityContract } from '../contract/index.js';
import type { User } from '../schema/index.js';
import type { AdminSecurityService } from '../service/device/admin-security.service.js';
import { findAccountRole } from '../service/login/account-role.js';
import type { PhoneLoginDeps, PhoneVerificationDeps } from '../service/phone/phone.types.js';
import type { SessionDeps } from '../service/session/session.types.js';
import type { IdentityDeps } from '../service/shared/deps.js';
import type { WithdrawalPinService } from '../service/security/withdrawal-pin.service.js';

export type IdentityRouterDeps = {
  identity: IdentityDeps;
  sessions: SessionDeps;
  phoneLogin: PhoneLoginDeps;
  phoneVerification: PhoneVerificationDeps;
  realtime: RealtimeTransport;
  adminSecurity: AdminSecurityService;
  withdrawalPin: WithdrawalPinService;
};

const REACHABLE_DURING_TWO_FACTOR_SETUP: ReadonlySet<string> = new Set([
  'register',
  'socialProviders',
  'startSocialSignIn',
  'socialCallback',
  'usernameAvailable',
  'registrationPolicy',
  'login',
  'phoneLoginRequest',
  'phoneLoginVerify',
  'logout',
  'requestPasswordReset',
  'verifyPasswordResetOtp',
  'resetPassword',
  'me',
  'security.me',
  'streamSession',
  'enable2fa',
  'verify2fa',
  'sendTwoFactorOtp',
  'twoFactorStatus',
  'phoneVerification.request',
  'phoneVerification.confirm',
  'sessions.listMine',
  'sessions.revokeMine',
]);

export type IdentityOs = ReturnType<typeof implementIdentityContract>;

export function implementIdentityContract() {
  return implementContract(identityContract).use(({ context, path, next }) => {
    const procedure = path.slice(1).join('.');
    if (context.auth?.twoFactorSetupRequired && !REACHABLE_DURING_TWO_FACTOR_SETUP.has(procedure)) {
      throw new ORPCError('FORBIDDEN', {
        message: 'Set up two-factor authentication to continue',
        data: { reason: AuthGuardReasonSchema.enum.two_factor_setup_required },
      });
    }
    return next({ context: { resHeaders: context.resHeaders ?? new Headers() } });
  });
}

export function requireSessionId(context: OssContext) {
  const sessionId = getSessionId(context, STAFF_ALLOWED_DURING_TWO_FACTOR_SETUP);
  if (!sessionId) {
    throw new ORPCError('UNAUTHORIZED', { message: 'Not signed in.' });
  }
  return sessionId;
}

export async function assertMayActOnAccount(
  identity: IdentityDeps,
  adminGuard: AdminGuard,
  context: OssContext,
  userId: User['id'],
) {
  const role = await findAccountRole(identity, userId);
  if (role !== null && role !== 'player') {
    await adminGuard.assertSuperAdmin(context);
  }
}
