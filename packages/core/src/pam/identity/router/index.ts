import { implement, ORPCError } from '@orpc/server';
import {
  type OssContext,
  AdminGuard,
  mapErrors,
  getUserId,
  getSessionId,
  STAFF_ALLOWED,
  STAFF_ALLOWED_DURING_TWO_FACTOR_SETUP,
  createEventStreamGenerator,
} from '@openora/core/server';
import {
  AuthGuardReasonSchema,
  AvatarRefusedError,
  type RealtimeTransport,
} from '@openora/core/contracts';
import { identityContract } from '../contract/index.js';
import type { User, Session } from '../schema/index.js';
import { requestPhoneLoginOtp } from '../service/phone/request-phone-login-otp.js';
import { verifyPhoneLoginOtp } from '../service/phone/verify-phone-login-otp.js';
import { type PhoneLoginDeps, type PhoneVerificationDeps } from '../service/phone/phone.types.js';
import { requestPhoneVerification } from '../service/phone/request-phone-verification.js';
import { confirmPhoneVerification } from '../service/phone/confirm-phone-verification.js';
import { OtpDeliveryFailedError } from '../../shared/otp.js';
import type { WithdrawalPinService } from '../service/withdrawal-pin/withdrawal-pin.service.js';
import { AvatarHostNotAllowedError } from '../service/profile/profile.errors.js';
import { UsernameConflictError } from '../service/registration/registration.errors.js';
import { UserNotFoundError } from '../service/shared/shared.errors.js';
import { findAccountRole } from '../service/login/account-role.js';
import { registerUser } from '../service/registration/register-user.js';
import { listSocialProviders } from '../service/social/list-social-providers.js';
import { beginSocialSignIn } from '../service/social/begin-social-sign-in.js';
import { socialCallback } from '../service/social/social-callback.js';
import { isUsernameAvailable } from '../service/registration/is-username-available.js';
import { getRegistrationPolicy } from '../service/registration/get-registration-policy.js';
import { signIn } from '../service/login/sign-in.js';
import { signOut } from '../service/session/sign-out.js';
import { getMe } from '../service/profile/get-me.js';
import { readSecurityControls } from '../service/preferences/read-security-controls.js';
import { setLoginWithdrawalAlerts } from '../service/preferences/set-login-withdrawal-alerts.js';
import { setAutoLogoutDuration } from '../service/preferences/set-auto-logout-duration.js';
import { setRequireTwoFactorOnLogin } from '../service/preferences/set-require-two-factor-on-login.js';
import { setAntiPhishingCode } from '../service/preferences/set-anti-phishing-code.js';
import { enableTwoFactor } from '../service/two-factor/enable-two-factor.js';
import { verifyTwoFactor } from '../service/two-factor/verify-two-factor.js';
import { disableTwoFactor } from '../service/two-factor/disable-two-factor.js';
import { sendTwoFactorOtp } from '../service/two-factor/send-two-factor-otp.js';
import { getTwoFactorStatus } from '../service/two-factor/get-two-factor-status.js';
import { regenerateBackupCodes } from '../service/two-factor/regenerate-backup-codes.js';
import { requestPasswordReset } from '../service/password/request-password-reset.js';
import { verifyPasswordResetOtp } from '../service/password/verify-password-reset-otp.js';
import { resetPassword } from '../service/password/reset-password.js';
import { changePassword } from '../service/password/change-password.js';
import { sendEmailVerification } from '../service/email/send-email-verification.js';
import { verifyEmail } from '../service/email/verify-email.js';
import { requestEmailChange } from '../service/email/request-email-change.js';
import { confirmEmailChange } from '../service/email/confirm-email-change.js';
import { updateProfile } from '../service/profile/update-profile.js';
import { unlockUser } from '../service/login/unlock-user.js';
import { adminRequestPasswordReset } from '../service/password/admin-request-password-reset.js';
import { trustCurrentDevice } from '../service/device/trust-current-device.js';
import { type IdentityDeps } from '../service/shared/deps.js';
import {
  SessionNotFoundError,
  CurrentSessionRevokeError,
} from '../service/session/session.errors.js';
import { listSessions } from '../service/session/list-sessions.js';
import { revokeSession } from '../service/session/revoke-session.js';
import { revokeAllSessions } from '../service/session/revoke-all-sessions.js';
import { revokeOwnSession } from '../service/session/revoke-own-session.js';
import { listAllActiveSessions } from '../service/session/list-all-active-sessions.js';
import { type SessionDeps } from '../service/session/session.types.js';
import {
  TrustedDeviceNotFoundError,
  SelfTwoFactorResetError,
  TwoFactorNotEnabledError,
} from '../service/device/device.errors.js';
import { type AdminSecurityService } from '../service/device/admin-security.service.js';
import { UnsupportedLanguageError } from '../../shared/language.js';
import { UsernameBlockedError } from '../../shared/username.js';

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

function requireSessionId(context: OssContext) {
  const sessionId = getSessionId(context, STAFF_ALLOWED_DURING_TWO_FACTOR_SETUP);
  if (!sessionId) {
    throw new ORPCError('UNAUTHORIZED', { message: 'Not signed in.' });
  }
  return sessionId;
}

export function sessionEventsChannel(userId: User['id']): string {
  return `identity:session-events:${userId}`;
}

export type SessionEventsPush =
  | { type: 'revoked-all'; exceptSessionId?: Session['id'] }
  | { type: 'session-revoked'; sessionId: Session['id'] }
  | { type: 'unlocked' };

export function createIdentityRouter(
  identity: IdentityDeps,
  sessionSvc: SessionDeps,
  phoneLogin: PhoneLoginDeps,
  phoneVerification: PhoneVerificationDeps,
  adminGuard: AdminGuard,
  realtime: RealtimeTransport,
  adminSecurity: AdminSecurityService,
  withdrawalPin: WithdrawalPinService,
) {
  const assertMayActOnAccount = async (context: OssContext, userId: User['id']) => {
    const role = await findAccountRole(identity, userId);
    if (role !== null && role !== 'player') {
      await adminGuard.assertSuperAdmin(context);
    }
  };

  const os = implement(identityContract)
    .$context<OssContext>()
    .use(({ context, path, next }) => {
      const procedure = path.slice(1).join('.');
      if (
        context.auth?.twoFactorSetupRequired &&
        !REACHABLE_DURING_TWO_FACTOR_SETUP.has(procedure)
      ) {
        throw new ORPCError('FORBIDDEN', {
          message: 'Set up two-factor authentication to continue',
          data: { reason: AuthGuardReasonSchema.enum.two_factor_setup_required },
        });
      }
      return next();
    });

  return os.router({
    register: os.register.handler(({ input, context }) =>
      mapErrors({ CONFLICT: UsernameConflictError, BAD_REQUEST: UsernameBlockedError }, () =>
        registerUser(identity, input, context.request.headers),
      ),
    ),

    socialProviders: os.socialProviders.handler(() => listSocialProviders(identity)),

    startSocialSignIn: os.startSocialSignIn.handler(({ input, context }) =>
      beginSocialSignIn(
        identity,
        input,
        context.request.headers,
        context.resHeaders ?? new Headers(),
      ),
    ),

    socialCallback: os.socialCallback.handler(({ input, context }) =>
      socialCallback(identity, input, context.request.headers, context.resHeaders ?? new Headers()),
    ),

    usernameAvailable: os.usernameAvailable.handler(({ input, context }) =>
      isUsernameAvailable(identity, input.username, context.request.headers),
    ),

    registrationPolicy: os.registrationPolicy.handler(() => getRegistrationPolicy(identity)),

    login: os.login.handler(({ input, context }) =>
      signIn(identity, input, context.request.headers, context.resHeaders ?? new Headers()),
    ),

    phoneLoginRequest: os.phoneLoginRequest.handler(({ input, context }) =>
      mapErrors({ SERVICE_UNAVAILABLE: OtpDeliveryFailedError }, () =>
        requestPhoneLoginOtp(phoneLogin, { ...input, ...context.clientMeta }),
      ),
    ),

    phoneLoginVerify: os.phoneLoginVerify.handler(({ input, context }) => {
      return verifyPhoneLoginOtp(
        phoneLogin,
        { ...input, ...context.clientMeta },
        context.resHeaders ?? new Headers(),
      );
    }),

    logout: os.logout.handler(({ context }) =>
      signOut(identity, context.request.headers, context.resHeaders ?? new Headers()),
    ),

    me: os.me.handler(({ input, context }) => {
      if (context.resHeaders) {
        context.resHeaders.set('Cache-Control', 'no-store, no-cache, must-revalidate');
        context.resHeaders.set('Pragma', 'no-cache');
        context.resHeaders.set('Expires', '0');
      }
      return getMe(identity, context.request.headers, input?.audience ?? 'player');
    }),

    security: {
      me: os.security.me.handler(({ context }) =>
        readSecurityControls(identity, context.request.headers),
      ),

      loginWithdrawalAlerts: os.security.loginWithdrawalAlerts.handler(({ input, context }) =>
        setLoginWithdrawalAlerts(identity, input, context.request.headers),
      ),

      autoLogout: os.security.autoLogout.handler(({ input, context }) =>
        setAutoLogoutDuration(identity, input, context.request.headers),
      ),

      requireTwoFactorOnLogin: os.security.requireTwoFactorOnLogin.handler(({ input, context }) =>
        setRequireTwoFactorOnLogin(identity, input, context.request.headers),
      ),

      setWithdrawalPin: os.security.setWithdrawalPin.handler(({ input, context }) =>
        withdrawalPin.set(getUserId(context), input, context.request.headers, context.clientMeta),
      ),

      removeWithdrawalPin: os.security.removeWithdrawalPin.handler(({ input, context }) =>
        withdrawalPin.remove(
          getUserId(context),
          input,
          context.request.headers,
          context.clientMeta,
        ),
      ),

      setAntiPhishingCode: os.security.setAntiPhishingCode.handler(({ input, context }) =>
        setAntiPhishingCode(identity, input, context.request.headers),
      ),
    },

    phoneVerification: {
      request: os.phoneVerification.request.handler(({ input, context }) =>
        mapErrors({ SERVICE_UNAVAILABLE: OtpDeliveryFailedError }, () =>
          requestPhoneVerification(phoneVerification, {
            userId: getUserId(context, STAFF_ALLOWED_DURING_TWO_FACTOR_SETUP),
            sessionId: requireSessionId(context),
            input,
            reqHeaders: context.request.headers,
            meta: context.clientMeta,
          }),
        ),
      ),

      confirm: os.phoneVerification.confirm.handler(({ input, context }) =>
        confirmPhoneVerification(phoneVerification, {
          userId: getUserId(context, STAFF_ALLOWED_DURING_TWO_FACTOR_SETUP),
          sessionId: requireSessionId(context),
          input,
          meta: context.clientMeta,
        }),
      ),
    },

    streamSession: os.streamSession.handler(({ signal, context }) => {
      const userId = getUserId(context, STAFF_ALLOWED_DURING_TWO_FACTOR_SETUP);
      const connectionSessionId = getSessionId(context, STAFF_ALLOWED_DURING_TWO_FACTOR_SETUP);
      return createEventStreamGenerator(
        (push) =>
          realtime.subscribe<SessionEventsPush>(sessionEventsChannel(userId), (event) => {
            if (event.type === 'unlocked') {
              push({ type: 'unlocked' });
              return;
            }
            if (event.type === 'session-revoked') {
              if (event.sessionId === connectionSessionId) {
                push({ type: 'revoked' });
              }
              return;
            }
            if (event.exceptSessionId && event.exceptSessionId === connectionSessionId) {
              return;
            }
            push({ type: 'revoked' });
          }),
        { signal },
      );
    }),

    enable2fa: os.enable2fa.handler(({ input, context }) =>
      mapErrors({ SERVICE_UNAVAILABLE: OtpDeliveryFailedError }, () =>
        enableTwoFactor(
          identity,
          input,
          context.request.headers,
          context.resHeaders ?? new Headers(),
        ),
      ),
    ),

    verify2fa: os.verify2fa.handler(({ input, context }) =>
      verifyTwoFactor(
        identity,
        input,
        context.request.headers,
        context.resHeaders ?? new Headers(),
      ),
    ),

    disable2fa: os.disable2fa.handler(({ input, context }) =>
      disableTwoFactor(
        identity,
        input,
        context.request.headers,
        context.resHeaders ?? new Headers(),
      ),
    ),

    sendTwoFactorOtp: os.sendTwoFactorOtp.handler(({ context }) =>
      mapErrors({ SERVICE_UNAVAILABLE: OtpDeliveryFailedError }, () =>
        sendTwoFactorOtp(identity, context.request.headers, context.resHeaders ?? new Headers()),
      ),
    ),

    twoFactorStatus: os.twoFactorStatus.handler(({ context }) =>
      getTwoFactorStatus(identity, context.request.headers),
    ),

    regenerateBackupCodes: os.regenerateBackupCodes.handler(({ input, context }) =>
      regenerateBackupCodes(
        identity,
        input,
        context.request.headers,
        context.resHeaders ?? new Headers(),
      ),
    ),

    requestPasswordReset: os.requestPasswordReset.handler(({ input }) =>
      requestPasswordReset(identity, input),
    ),

    verifyPasswordResetOtp: os.verifyPasswordResetOtp.handler(({ input }) =>
      verifyPasswordResetOtp(identity, input),
    ),

    resetPassword: os.resetPassword.handler(({ input }) => resetPassword(identity, input)),

    changePassword: os.changePassword.handler(({ input, context }) =>
      changePassword(
        identity,
        input,
        context.request.headers,
        context.resHeaders ?? new Headers(),
        {
          userId: getUserId(context, STAFF_ALLOWED),
          sessionId: requireSessionId(context),
        },
      ),
    ),

    sendEmailVerification: os.sendEmailVerification.handler(({ input, context }) =>
      sendEmailVerification(identity, input, context.request.headers),
    ),

    verifyEmail: os.verifyEmail.handler(({ input, context }) =>
      verifyEmail(identity, input, context.request.headers, context.resHeaders ?? new Headers()),
    ),

    requestEmailChange: os.requestEmailChange.handler(({ input, context }) =>
      requestEmailChange(
        identity,
        input,
        context.request.headers,
        context.resHeaders ?? new Headers(),
      ),
    ),

    confirmEmailChange: os.confirmEmailChange.handler(({ input, context }) =>
      confirmEmailChange(
        identity,
        input,
        context.request.headers,
        context.resHeaders ?? new Headers(),
      ),
    ),

    updateProfile: os.updateProfile.handler(({ input, context }) =>
      mapErrors(
        { BAD_REQUEST: [UnsupportedLanguageError, AvatarHostNotAllowedError, AvatarRefusedError] },
        () => updateProfile(identity, input, context.request.headers),
      ),
    ),

    unlockUser: os.unlockUser.handler(async ({ input, context }) => {
      const caller = await adminGuard.assert(context, 'player', 'update');
      await assertMayActOnAccount(context, input.userId);
      return mapErrors({ NOT_FOUND: UserNotFoundError }, () =>
        unlockUser(identity, input.userId, caller.userId, {
          ip: caller.ip,
          userAgent: caller.userAgent,
        }),
      );
    }),

    adminRequestPasswordReset: os.adminRequestPasswordReset.handler(async ({ input, context }) => {
      const caller = await adminGuard.assert(context, 'player', 'update');
      await assertMayActOnAccount(context, input.userId);
      return mapErrors({ NOT_FOUND: UserNotFoundError }, () =>
        adminRequestPasswordReset(identity, input.userId, caller.userId, {
          ip: caller.ip,
          userAgent: caller.userAgent,
        }),
      );
    }),

    sessions: {
      list: os.sessions.list.handler(async ({ input, context }) => {
        await adminGuard.assert(context, 'sessions', 'view');
        return listSessions(sessionSvc, {
          userId: input.userId,
          currentSessionId: getSessionId(context, STAFF_ALLOWED),
          page: input.page,
          limit: input.limit,
          sortBy: input.sortBy,
          sortOrder: input.sortOrder,
        });
      }),
      revoke: os.sessions.revoke.handler(async ({ input, context }) => {
        const caller = await adminGuard.assert(context, 'sessions', 'revoke');
        return mapErrors({ NOT_FOUND: SessionNotFoundError }, () =>
          revokeSession(sessionSvc, input.userId, input.id, caller.userId, {
            ip: caller.ip,
            userAgent: caller.userAgent,
          }),
        );
      }),
      revokeAll: os.sessions.revokeAll.handler(async ({ input, context }) => {
        const caller = await adminGuard.assert(context, 'sessions', 'revoke');
        return revokeAllSessions(sessionSvc, input.userId, caller.userId, {
          ip: caller.ip,
          userAgent: caller.userAgent,
        });
      }),

      listMine: os.sessions.listMine.handler(({ input, context }) =>
        listSessions(sessionSvc, {
          userId: getUserId(context, STAFF_ALLOWED_DURING_TWO_FACTOR_SETUP),
          currentSessionId: getSessionId(context, STAFF_ALLOWED_DURING_TWO_FACTOR_SETUP),
          activeOnly: true,
          page: input.page,
          limit: input.limit,
          sortBy: input.sortBy,
          sortOrder: input.sortOrder,
        }),
      ),

      revokeMine: os.sessions.revokeMine.handler(({ input, context }) => {
        const userId = getUserId(context, STAFF_ALLOWED_DURING_TWO_FACTOR_SETUP);
        return mapErrors(
          { NOT_FOUND: SessionNotFoundError, CONFLICT: CurrentSessionRevokeError },
          () =>
            revokeOwnSession(
              sessionSvc,
              userId,
              input.id,
              getSessionId(context, STAFF_ALLOWED_DURING_TWO_FACTOR_SETUP),
              context.clientMeta,
            ),
        );
      }),

      listAll: os.sessions.listAll.handler(async ({ input, context }) => {
        await adminGuard.assert(context, 'sessions', 'view');
        await adminGuard.assert(context, 'player', 'view');
        return listAllActiveSessions(sessionSvc, {
          role: input.role,
          query: input.query,
          currentSessionId: getSessionId(context, STAFF_ALLOWED),
          page: input.page,
          limit: input.limit,
          sortBy: input.sortBy,
          sortOrder: input.sortOrder,
        });
      }),
    },

    adminSecurity: {
      status: os.adminSecurity.status.handler(({ context }) =>
        adminSecurity.status(getUserId(context, STAFF_ALLOWED), context.clientMeta.userAgent),
      ),

      trustedDevices: os.adminSecurity.trustedDevices.handler(({ context }) =>
        adminSecurity.listTrustedDevices(
          getUserId(context, STAFF_ALLOWED),
          context.clientMeta.userAgent,
        ),
      ),

      trustCurrentDevice: os.adminSecurity.trustCurrentDevice.handler(({ input, context }) =>
        trustCurrentDevice(
          identity,
          input,
          context.request.headers,
          context.resHeaders ?? new Headers(),
        ),
      ),

      revokeTrustedDevice: os.adminSecurity.revokeTrustedDevice.handler(({ input, context }) => {
        const userId = getUserId(context, STAFF_ALLOWED);
        return mapErrors({ NOT_FOUND: TrustedDeviceNotFoundError }, () =>
          adminSecurity.revokeTrustedDevice(
            userId,
            input.id,
            userId,
            context.clientMeta,
            getSessionId(context, STAFF_ALLOWED),
          ),
        );
      }),

      resetUserTwoFactor: os.adminSecurity.resetUserTwoFactor.handler(
        async ({ input, context }) => {
          const caller = await adminGuard.assertSuperAdmin(context, {
            resource: 'player',
            action: 'resetTwoFactor',
          });
          return mapErrors(
            { NOT_FOUND: UserNotFoundError, CONFLICT: SelfTwoFactorResetError },
            () =>
              adminSecurity.resetTwoFactor(input.userId, caller.userId, input.reason, {
                ip: caller.ip,
                userAgent: caller.userAgent,
              }),
          );
        },
      ),

      resetPlayerTwoFactor: os.adminSecurity.resetPlayerTwoFactor.handler(
        async ({ input, context }) => {
          const caller = await adminGuard.assert(context, 'player', 'update');
          return mapErrors(
            { NOT_FOUND: UserNotFoundError, CONFLICT: TwoFactorNotEnabledError },
            () =>
              adminSecurity.resetPlayerTwoFactor(input.userId, caller.userId, input.reason, {
                ip: caller.ip,
                userAgent: caller.userAgent,
              }),
          );
        },
      ),

      revokeUserTrustedDevice: os.adminSecurity.revokeUserTrustedDevice.handler(
        async ({ input, context }) => {
          const caller = await adminGuard.assertSuperAdmin(context, {
            resource: 'player',
            action: 'revokeTrustedDevice',
          });
          return mapErrors({ NOT_FOUND: TrustedDeviceNotFoundError }, () =>
            adminSecurity.revokeTrustedDevice(input.userId, input.id, caller.userId, {
              ip: caller.ip,
              userAgent: caller.userAgent,
            }),
          );
        },
      ),
    },
  });
}
