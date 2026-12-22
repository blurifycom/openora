import { mapErrors } from '@openora/core/server';
import { OtpDeliveryFailedError } from '../../shared/otp.js';
import { enableTwoFactor } from '../service/two-factor/enable-two-factor.js';
import { verifyTwoFactor } from '../service/two-factor/verify-two-factor.js';
import { disableTwoFactor } from '../service/two-factor/disable-two-factor.js';
import { sendTwoFactorOtp } from '../service/two-factor/send-two-factor-otp.js';
import { getTwoFactorStatus } from '../service/two-factor/get-two-factor-status.js';
import { regenerateBackupCodes } from '../service/two-factor/regenerate-backup-codes.js';
import { type IdentityOs, type IdentityRouterDeps } from './shared.js';

export function twoFactorRouter(os: IdentityOs, { identity }: IdentityRouterDeps) {
  return {
    enable2fa: os.enable2fa.handler(({ input, context }) =>
      mapErrors({ SERVICE_UNAVAILABLE: OtpDeliveryFailedError }, () =>
        enableTwoFactor(identity, input, context.request.headers, context.resHeaders),
      ),
    ),

    verify2fa: os.verify2fa.handler(({ input, context }) =>
      verifyTwoFactor(identity, input, context.request.headers, context.resHeaders),
    ),

    disable2fa: os.disable2fa.handler(({ input, context }) =>
      disableTwoFactor(identity, input, context.request.headers, context.resHeaders),
    ),

    sendTwoFactorOtp: os.sendTwoFactorOtp.handler(({ context }) =>
      mapErrors({ SERVICE_UNAVAILABLE: OtpDeliveryFailedError }, () =>
        sendTwoFactorOtp(identity, context.request.headers, context.resHeaders),
      ),
    ),

    twoFactorStatus: os.twoFactorStatus.handler(({ context }) =>
      getTwoFactorStatus(identity, context.request.headers),
    ),

    regenerateBackupCodes: os.regenerateBackupCodes.handler(({ input, context }) =>
      regenerateBackupCodes(identity, input, context.request.headers, context.resHeaders),
    ),
  };
}
