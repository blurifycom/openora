import * as z from 'zod';
import { oc } from '@orpc/contract';
import {
  LoginInputSchema,
  UserSchema,
  TwoFactorDeliveryMethodSchema,
  LoginSecurityStateSchema,
  IdentitySuccessSchema,
  UuidSchema,
} from '@openora/core/contracts';
import { SessionSchema } from './session.js';

export const loginContract = {
  login: oc
    .route({ method: 'POST', path: '/identity/login' })
    .input(LoginInputSchema)
    .output(
      z.object({
        user: UserSchema.optional(),
        session: SessionSchema.optional(),
        twoFactorRedirect: z.boolean().optional(),
        twoFactorMethod: TwoFactorDeliveryMethodSchema.optional(),
        security: LoginSecurityStateSchema.optional(),
        trustedDeviceDays: z.number().int().nonnegative().optional(),
      }),
    ),

  logout: oc.route({ method: 'POST', path: '/identity/logout' }).output(IdentitySuccessSchema),

  unlockUser: oc
    .route({ method: 'POST', path: '/identity/unlock' })
    .input(z.object({ userId: UuidSchema }))
    .output(IdentitySuccessSchema),
};
