import * as z from 'zod';
import { oc } from '@orpc/contract';
import {
  UserSchema,
  LoginSecurityStateSchema,
  PhoneLoginRequestInputSchema,
  PhoneLoginRequestOutputSchema,
  PhoneLoginVerifyInputSchema,
  SecurityControlsSchema,
  PhoneVerificationRequestInputSchema,
  PhoneVerificationRequestOutputSchema,
  PhoneVerificationConfirmInputSchema,
} from '@openora/core/contracts';
import { SessionSchema } from './session.js';

export const phoneContract = {
  phoneLoginRequest: oc
    .route({ method: 'POST', path: '/identity/phone-login/request' })
    .input(PhoneLoginRequestInputSchema)
    .output(PhoneLoginRequestOutputSchema),

  phoneLoginVerify: oc
    .route({ method: 'POST', path: '/identity/phone-login/verify' })
    .input(PhoneLoginVerifyInputSchema)
    .output(
      z.object({ user: UserSchema, session: SessionSchema, security: LoginSecurityStateSchema }),
    ),

  phoneVerification: {
    request: oc
      .route({ method: 'POST', path: '/identity/phone-verification/request' })
      .input(PhoneVerificationRequestInputSchema)
      .output(PhoneVerificationRequestOutputSchema),

    confirm: oc
      .route({ method: 'POST', path: '/identity/phone-verification/confirm' })
      .input(PhoneVerificationConfirmInputSchema)
      .output(SecurityControlsSchema),
  },
};
