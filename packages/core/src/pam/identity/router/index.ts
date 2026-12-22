import type { AdminGuard } from '@openora/core/server';
import { deviceRouter } from './device.router.js';
import { emailRouter } from './email.router.js';
import { loginRouter } from './login.router.js';
import { passwordRouter } from './password.router.js';
import { phoneRouter } from './phone.router.js';
import { profileRouter } from './profile.router.js';
import { registrationRouter } from './registration.router.js';
import { securityRouter } from './security.router.js';
import { sessionRouter } from './session.router.js';
import { socialRouter } from './social.router.js';
import { twoFactorRouter } from './two-factor.router.js';
import { implementIdentityContract, type IdentityRouterDeps } from './shared.js';

export function createIdentityRouter(deps: IdentityRouterDeps, adminGuard: AdminGuard) {
  const os = implementIdentityContract();

  return os.router({
    ...deviceRouter(os, deps, adminGuard),
    ...emailRouter(os, deps),
    ...loginRouter(os, deps, adminGuard),
    ...passwordRouter(os, deps, adminGuard),
    ...phoneRouter(os, deps),
    ...profileRouter(os, deps),
    ...registrationRouter(os, deps),
    ...securityRouter(os, deps),
    ...sessionRouter(os, deps, adminGuard),
    ...socialRouter(os, deps),
    ...twoFactorRouter(os, deps),
  });
}
