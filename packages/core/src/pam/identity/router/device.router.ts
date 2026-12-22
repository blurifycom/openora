import {
  type AdminGuard,
  mapErrors,
  getUserId,
  getSessionId,
  STAFF_ALLOWED,
} from '@openora/core/server';
import { UserNotFoundError } from '../service/shared/shared.errors.js';
import { trustCurrentDevice } from '../service/device/trust-current-device.js';
import {
  TrustedDeviceNotFoundError,
  SelfTwoFactorResetError,
  TwoFactorNotEnabledError,
} from '../service/device/device.errors.js';
import { type IdentityOs, type IdentityRouterDeps } from './shared.js';

export function deviceRouter(
  os: IdentityOs,
  { identity, adminSecurity }: IdentityRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    adminSecurity: {
      status: os.adminSecurity.status.handler(({ context }) =>
        adminSecurity.status(getUserId(context, STAFF_ALLOWED), context.clientMeta.userAgent),
      ),

      trustedDevices: os.adminSecurity.trustedDevices.handler(({ context }) =>
        adminSecurity.listTrustedDevices(
          getUserId(context, STAFF_ALLOWED),
          context.clientMeta.userAgent,
        ),
      ),

      trustCurrentDevice: os.adminSecurity.trustCurrentDevice.handler(({ input, context }) =>
        trustCurrentDevice(identity, input, context.request.headers, context.resHeaders),
      ),

      revokeTrustedDevice: os.adminSecurity.revokeTrustedDevice.handler(({ input, context }) => {
        const userId = getUserId(context, STAFF_ALLOWED);
        return mapErrors({ NOT_FOUND: TrustedDeviceNotFoundError }, () =>
          adminSecurity.revokeTrustedDevice(
            userId,
            input.id,
            userId,
            context.clientMeta,
            getSessionId(context, STAFF_ALLOWED),
          ),
        );
      }),

      resetUserTwoFactor: os.adminSecurity.resetUserTwoFactor.handler(
        async ({ input, context }) => {
          const caller = await adminGuard.assertSuperAdmin(context, {
            resource: 'player',
            action: 'resetTwoFactor',
          });
          return mapErrors(
            { NOT_FOUND: UserNotFoundError, CONFLICT: SelfTwoFactorResetError },
            () =>
              adminSecurity.resetTwoFactor(input.userId, caller.userId, input.reason, {
                ip: caller.ip,
                userAgent: caller.userAgent,
              }),
          );
        },
      ),

      resetPlayerTwoFactor: os.adminSecurity.resetPlayerTwoFactor.handler(
        async ({ input, context }) => {
          const caller = await adminGuard.assert(context, 'player', 'update');
          return mapErrors(
            { NOT_FOUND: UserNotFoundError, CONFLICT: TwoFactorNotEnabledError },
            () =>
              adminSecurity.resetPlayerTwoFactor(input.userId, caller.userId, input.reason, {
                ip: caller.ip,
                userAgent: caller.userAgent,
              }),
          );
        },
      ),

      revokeUserTrustedDevice: os.adminSecurity.revokeUserTrustedDevice.handler(
        async ({ input, context }) => {
          const caller = await adminGuard.assertSuperAdmin(context, {
            resource: 'player',
            action: 'revokeTrustedDevice',
          });
          return mapErrors({ NOT_FOUND: TrustedDeviceNotFoundError }, () =>
            adminSecurity.revokeTrustedDevice(input.userId, input.id, caller.userId, {
              ip: caller.ip,
              userAgent: caller.userAgent,
            }),
          );
        },
      ),
    },
  };
}
