import { type AdminGuard, mapErrors } from '@openora/core/server';
import { UserNotFoundError } from '../service/shared/shared.errors.js';
import { signIn } from '../service/login/sign-in.js';
import { signOut } from '../service/session/sign-out.js';
import { unlockUser } from '../service/login/unlock-user.js';
import { type IdentityOs, type IdentityRouterDeps, assertMayActOnAccount } from './shared.js';

export function loginRouter(
  os: IdentityOs,
  { identity }: IdentityRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    login: os.login.handler(({ input, context }) =>
      signIn(identity, input, context.request.headers, context.resHeaders),
    ),

    logout: os.logout.handler(({ context }) =>
      signOut(identity, context.request.headers, context.resHeaders),
    ),

    unlockUser: os.unlockUser.handler(async ({ input, context }) => {
      const caller = await adminGuard.assert(context, 'player', 'update');
      await assertMayActOnAccount(identity, adminGuard, context, input.userId);
      return mapErrors({ NOT_FOUND: UserNotFoundError }, () =>
        unlockUser(identity, input.userId, caller.userId, {
          ip: caller.ip,
          userAgent: caller.userAgent,
        }),
      );
    }),
  };
}
