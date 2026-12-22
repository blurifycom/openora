import { type AdminGuard, mapErrors, getUserId, STAFF_ALLOWED } from '@openora/core/server';
import { UserNotFoundError } from '../service/shared/shared.errors.js';
import { requestPasswordReset } from '../service/password/request-password-reset.js';
import { verifyPasswordResetOtp } from '../service/password/verify-password-reset-otp.js';
import { resetPassword } from '../service/password/reset-password.js';
import { changePassword } from '../service/password/change-password.js';
import { adminRequestPasswordReset } from '../service/password/admin-request-password-reset.js';
import {
  type IdentityOs,
  type IdentityRouterDeps,
  requireSessionId,
  assertMayActOnAccount,
} from './shared.js';

export function passwordRouter(
  os: IdentityOs,
  { identity }: IdentityRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    requestPasswordReset: os.requestPasswordReset.handler(({ input }) =>
      requestPasswordReset(identity, input),
    ),

    verifyPasswordResetOtp: os.verifyPasswordResetOtp.handler(({ input }) =>
      verifyPasswordResetOtp(identity, input),
    ),

    resetPassword: os.resetPassword.handler(({ input }) => resetPassword(identity, input)),

    changePassword: os.changePassword.handler(({ input, context }) =>
      changePassword(identity, {
        input,
        reqHeaders: context.request.headers,
        resHeaders: context.resHeaders,
        userId: getUserId(context, STAFF_ALLOWED),
        sessionId: requireSessionId(context),
      }),
    ),

    adminRequestPasswordReset: os.adminRequestPasswordReset.handler(async ({ input, context }) => {
      const caller = await adminGuard.assert(context, 'player', 'update');
      await assertMayActOnAccount(identity, adminGuard, context, input.userId);
      return mapErrors({ NOT_FOUND: UserNotFoundError }, () =>
        adminRequestPasswordReset(identity, input.userId, caller.userId, {
          ip: caller.ip,
          userAgent: caller.userAgent,
        }),
      );
    }),
  };
}
