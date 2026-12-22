import { oc } from '@orpc/contract';
import {
  IdentitySuccessSchema,
  Enable2faInputSchema,
  Enable2faResultSchema,
  Verify2faInputSchema,
  Verify2faOutputSchema,
  Disable2faInputSchema,
  SendTwoFactorOtpResultSchema,
  TwoFactorStatusSchema,
  RegenerateBackupCodesInputSchema,
  BackupCodesResultSchema,
} from '@openora/core/contracts';

export const twoFactorContract = {
  enable2fa: oc
    .route({ method: 'POST', path: '/identity/2fa/enable' })
    .input(Enable2faInputSchema)
    .output(Enable2faResultSchema),

  verify2fa: oc
    .route({ method: 'POST', path: '/identity/2fa/verify' })
    .input(Verify2faInputSchema)
    .output(Verify2faOutputSchema),

  disable2fa: oc
    .route({ method: 'POST', path: '/identity/2fa/disable' })
    .input(Disable2faInputSchema)
    .output(IdentitySuccessSchema),

  sendTwoFactorOtp: oc
    .route({ method: 'POST', path: '/identity/2fa/otp/send' })
    .output(SendTwoFactorOtpResultSchema),

  twoFactorStatus: oc
    .route({ method: 'GET', path: '/identity/2fa/status' })
    .output(TwoFactorStatusSchema),

  regenerateBackupCodes: oc
    .route({ method: 'POST', path: '/identity/2fa/backup-codes/regenerate' })
    .input(RegenerateBackupCodesInputSchema)
    .output(BackupCodesResultSchema),
};
