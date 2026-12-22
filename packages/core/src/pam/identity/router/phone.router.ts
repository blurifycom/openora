import { mapErrors, getUserId, STAFF_ALLOWED_DURING_TWO_FACTOR_SETUP } from '@openora/core/server';
import { requestPhoneLoginOtp } from '../service/phone/request-phone-login-otp.js';
import { verifyPhoneLoginOtp } from '../service/phone/verify-phone-login-otp.js';
import { requestPhoneVerification } from '../service/phone/request-phone-verification.js';
import { confirmPhoneVerification } from '../service/phone/confirm-phone-verification.js';
import { OtpDeliveryFailedError } from '../../shared/otp.js';
import { type IdentityOs, type IdentityRouterDeps, requireSessionId } from './shared.js';

export function phoneRouter(os: IdentityOs, { phoneLogin, phoneVerification }: IdentityRouterDeps) {
  return {
    phoneLoginRequest: os.phoneLoginRequest.handler(({ input, context }) =>
      mapErrors({ SERVICE_UNAVAILABLE: OtpDeliveryFailedError }, () =>
        requestPhoneLoginOtp(phoneLogin, { ...input, ...context.clientMeta }),
      ),
    ),

    phoneLoginVerify: os.phoneLoginVerify.handler(({ input, context }) => {
      return verifyPhoneLoginOtp(
        phoneLogin,
        { ...input, ...context.clientMeta },
        context.resHeaders,
      );
    }),

    phoneVerification: {
      request: os.phoneVerification.request.handler(({ input, context }) =>
        mapErrors({ SERVICE_UNAVAILABLE: OtpDeliveryFailedError }, () =>
          requestPhoneVerification(phoneVerification, {
            userId: getUserId(context, STAFF_ALLOWED_DURING_TWO_FACTOR_SETUP),
            sessionId: requireSessionId(context),
            input,
            reqHeaders: context.request.headers,
            meta: context.clientMeta,
          }),
        ),
      ),

      confirm: os.phoneVerification.confirm.handler(({ input, context }) =>
        confirmPhoneVerification(phoneVerification, {
          userId: getUserId(context, STAFF_ALLOWED_DURING_TWO_FACTOR_SETUP),
          sessionId: requireSessionId(context),
          input,
          meta: context.clientMeta,
        }),
      ),
    },
  };
}
