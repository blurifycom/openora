import * as z from 'zod';
import { oc } from '@orpc/contract';
import {
  IdentitySuccessSchema,
  RequestPasswordResetInputSchema,
  VerifyPasswordResetOtpInputSchema,
  ResetPasswordInputSchema,
  ChangePasswordInputSchema,
  UuidSchema,
} from '@openora/core/contracts';

export const passwordContract = {
  requestPasswordReset: oc
    .route({ method: 'POST', path: '/identity/password/forgot' })
    .input(RequestPasswordResetInputSchema)
    .output(IdentitySuccessSchema),

  verifyPasswordResetOtp: oc
    .route({ method: 'POST', path: '/identity/password/verify-otp' })
    .input(VerifyPasswordResetOtpInputSchema)
    .output(IdentitySuccessSchema),

  resetPassword: oc
    .route({ method: 'POST', path: '/identity/password/reset' })
    .input(ResetPasswordInputSchema)
    .output(IdentitySuccessSchema),

  changePassword: oc
    .route({ method: 'POST', path: '/identity/password/change' })
    .input(ChangePasswordInputSchema)
    .output(IdentitySuccessSchema),

  adminRequestPasswordReset: oc
    .route({ method: 'POST', path: '/identity/admin/password-reset' })
    .input(z.object({ userId: UuidSchema }))
    .output(IdentitySuccessSchema),
};
