import { getUserId } from '@openora/core/server';
import { readSecurityControls } from '../service/security/read-security-controls.js';
import { setLoginWithdrawalAlerts } from '../service/security/set-login-withdrawal-alerts.js';
import { setAutoLogoutDuration } from '../service/security/set-auto-logout-duration.js';
import { setRequireTwoFactorOnLogin } from '../service/security/set-require-two-factor-on-login.js';
import { setAntiPhishingCode } from '../service/security/set-anti-phishing-code.js';
import { type IdentityOs, type IdentityRouterDeps } from './shared.js';

export function securityRouter(os: IdentityOs, { identity, withdrawalPin }: IdentityRouterDeps) {
  return {
    security: {
      me: os.security.me.handler(({ context }) =>
        readSecurityControls(identity, context.request.headers),
      ),

      loginWithdrawalAlerts: os.security.loginWithdrawalAlerts.handler(({ input, context }) =>
        setLoginWithdrawalAlerts(identity, input, context.request.headers),
      ),

      autoLogout: os.security.autoLogout.handler(({ input, context }) =>
        setAutoLogoutDuration(identity, input, context.request.headers),
      ),

      requireTwoFactorOnLogin: os.security.requireTwoFactorOnLogin.handler(({ input, context }) =>
        setRequireTwoFactorOnLogin(identity, input, context.request.headers),
      ),

      setWithdrawalPin: os.security.setWithdrawalPin.handler(({ input, context }) =>
        withdrawalPin.set(getUserId(context), input, context.request.headers, context.clientMeta),
      ),

      removeWithdrawalPin: os.security.removeWithdrawalPin.handler(({ input, context }) =>
        withdrawalPin.remove(
          getUserId(context),
          input,
          context.request.headers,
          context.clientMeta,
        ),
      ),

      setAntiPhishingCode: os.security.setAntiPhishingCode.handler(({ input, context }) =>
        setAntiPhishingCode(identity, input, context.request.headers),
      ),
    },
  };
}
