import {
  type AdminGuard,
  actorFields,
  mapErrors,
  requireAdmin,
  getUserId,
  getSessionId,
  STAFF_ALLOWED,
} from '@openora/core/server';
import { UserNotFoundError } from '../service/shared/shared.errors.js';
import { trustCurrentDevice } from '../service/device/trust-current-device.js';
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
        return adminSecurity.revokeTrustedDevice({
          userId,
          deviceId: input.id,
          actorId: userId,
          meta: context.clientMeta,
          keepSessionId: getSessionId(context, STAFF_ALLOWED),
        });
      }),

      resetUserTwoFactor: os.adminSecurity.resetUserTwoFactor.handler(
        async ({ input, context }) => {
          const admin = await adminGuard.assertSuperAdmin(context, {
            resource: 'player',
            action: 'resetTwoFactor',
          });
          const { actorId, ...meta } = actorFields(admin);
          return mapErrors({ NOT_FOUND: UserNotFoundError }, () =>
            adminSecurity.resetTwoFactor(input.userId, actorId, input.reason, meta),
          );
        },
      ),

      resetPlayerTwoFactor: os.adminSecurity.resetPlayerTwoFactor
        .use(requireAdmin(adminGuard, 'player', 'update'))
        .handler(({ input, context }) => {
          const { actorId, ...meta } = actorFields(context.admin);
          return mapErrors({ NOT_FOUND: UserNotFoundError }, () =>
            adminSecurity.resetPlayerTwoFactor(input.userId, actorId, input.reason, meta),
          );
        }),

      revokeUserTrustedDevice: os.adminSecurity.revokeUserTrustedDevice.handler(
        async ({ input, context }) => {
          const admin = await adminGuard.assertSuperAdmin(context, {
            resource: 'player',
            action: 'revokeTrustedDevice',
          });
          const { actorId, ...meta } = actorFields(admin);
          return adminSecurity.revokeTrustedDevice({
            userId: input.userId,
            deviceId: input.id,
            actorId,
            meta,
          });
        },
      ),
    },
  };
}
