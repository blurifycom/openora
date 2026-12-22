import { oc } from '@orpc/contract';
import {
  SocialProvidersOutputSchema,
  StartSocialSignInInputSchema,
  StartSocialSignInOutputSchema,
  SocialCallbackInputSchema,
  SocialCallbackOutputSchema,
} from '@openora/core/contracts';

export const socialAuthContract = {
  socialProviders: oc
    .route({ method: 'GET', path: '/identity/social/providers' })
    .output(SocialProvidersOutputSchema),

  startSocialSignIn: oc
    .route({ method: 'POST', path: '/identity/social/sign-in' })
    .input(StartSocialSignInInputSchema)
    .output(StartSocialSignInOutputSchema),

  socialCallback: oc
    .route({
      method: 'GET',
      path: '/api/auth/callback/{provider}',
      successStatus: 302,
      outputStructure: 'detailed',
    })
    .input(SocialCallbackInputSchema)
    .output(SocialCallbackOutputSchema),
};
