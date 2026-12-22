import { registerUser } from '../service/registration/register-user.js';
import { isUsernameAvailable } from '../service/registration/is-username-available.js';
import { getRegistrationPolicy } from '../service/registration/get-registration-policy.js';
import { type IdentityOs, type IdentityRouterDeps } from './shared.js';

export function registrationRouter(os: IdentityOs, { identity }: IdentityRouterDeps) {
  return {
    register: os.register.handler(({ input, context }) =>
      registerUser(identity, input, context.request.headers),
    ),

    usernameAvailable: os.usernameAvailable.handler(({ input, context }) =>
      isUsernameAvailable(identity, input.username, context.request.headers),
    ),

    registrationPolicy: os.registrationPolicy.handler(() => getRegistrationPolicy(identity)),
  };
}
