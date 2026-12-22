import * as z from 'zod';
import { oc } from '@orpc/contract';
import { UserSchema, LoginAudienceSchema, UpdateProfileInputSchema } from '@openora/core/contracts';

export const identityProfileContract = {
  me: oc
    .route({ method: 'GET', path: '/identity/me' })
    .input(z.object({ audience: LoginAudienceSchema.optional() }).optional())
    .output(UserSchema.nullable()),

  updateProfile: oc
    .route({ method: 'PATCH', path: '/identity/profile' })
    .input(UpdateProfileInputSchema)
    .output(z.object({ user: UserSchema })),
};
