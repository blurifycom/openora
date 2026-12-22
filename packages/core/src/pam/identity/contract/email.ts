import * as z from 'zod';
import { oc } from '@orpc/contract';
import {
  UserSchema,
  IdentitySuccessSchema,
  ResendEmailVerificationInputSchema,
  VerifyEmailInputSchema,
  RequestEmailChangeInputSchema,
  ConfirmEmailChangeInputSchema,
} from '@openora/core/contracts';
import { SessionSchema } from './session.js';

export const emailContract = {
  sendEmailVerification: oc
    .route({ method: 'POST', path: '/identity/email/verify/send' })
    .input(ResendEmailVerificationInputSchema)
    .output(IdentitySuccessSchema),

  verifyEmail: oc
    .route({ method: 'POST', path: '/identity/email/verify' })
    .input(VerifyEmailInputSchema)
    .output(
      z.object({
        user: UserSchema.optional(),
        session: SessionSchema.optional(),
        twoFactorRedirect: z.boolean().optional(),
      }),
    ),

  requestEmailChange: oc
    .route({ method: 'POST', path: '/identity/email/change/request' })
    .input(RequestEmailChangeInputSchema)
    .output(IdentitySuccessSchema),

  confirmEmailChange: oc
    .route({ method: 'POST', path: '/identity/email/change/confirm' })
    .input(ConfirmEmailChangeInputSchema)
    .output(IdentitySuccessSchema),
};
