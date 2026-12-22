import { listSocialProviders } from '../service/social/list-social-providers.js';
import { beginSocialSignIn } from '../service/social/begin-social-sign-in.js';
import { socialCallback } from '../service/social/social-callback.js';
import { type IdentityOs, type IdentityRouterDeps } from './shared.js';

export function socialRouter(os: IdentityOs, { identity }: IdentityRouterDeps) {
  return {
    socialProviders: os.socialProviders.handler(() => listSocialProviders(identity)),

    startSocialSignIn: os.startSocialSignIn.handler(({ input, context }) =>
      beginSocialSignIn(identity, input, context.request.headers, context.resHeaders),
    ),

    socialCallback: os.socialCallback.handler(({ input, context }) =>
      socialCallback(identity, input, context.request.headers, context.resHeaders),
    ),
  };
}
