import { oc } from '@orpc/contract';
import {
  SecurityControlsSchema,
  SetLoginWithdrawalAlertsInputSchema,
  SetAutoLogoutInputSchema,
  SetRequireTwoFactorOnLoginInputSchema,
  SetWithdrawalPinInputSchema,
  RemoveWithdrawalPinInputSchema,
  SetAntiPhishingCodeInputSchema,
} from '@openora/core/contracts';

export const securityContract = {
  security: {
    me: oc.route({ method: 'GET', path: '/identity/security/me' }).output(SecurityControlsSchema),

    loginWithdrawalAlerts: oc
      .route({ method: 'POST', path: '/identity/security/login-withdrawal-alerts' })
      .input(SetLoginWithdrawalAlertsInputSchema)
      .output(SecurityControlsSchema),

    autoLogout: oc
      .route({ method: 'POST', path: '/identity/security/auto-logout' })
      .input(SetAutoLogoutInputSchema)
      .output(SecurityControlsSchema),

    requireTwoFactorOnLogin: oc
      .route({ method: 'POST', path: '/identity/security/require-two-factor' })
      .input(SetRequireTwoFactorOnLoginInputSchema)
      .output(SecurityControlsSchema),

    setWithdrawalPin: oc
      .route({ method: 'POST', path: '/identity/security/withdrawal-pin' })
      .input(SetWithdrawalPinInputSchema)
      .output(SecurityControlsSchema),

    removeWithdrawalPin: oc
      .route({ method: 'DELETE', path: '/identity/security/withdrawal-pin' })
      .input(RemoveWithdrawalPinInputSchema)
      .output(SecurityControlsSchema),

    setAntiPhishingCode: oc
      .route({ method: 'POST', path: '/identity/security/anti-phishing-code' })
      .input(SetAntiPhishingCodeInputSchema)
      .output(SecurityControlsSchema),
  },
};
