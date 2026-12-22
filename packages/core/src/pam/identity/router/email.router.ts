import { sendEmailVerification } from '../service/email/send-email-verification.js';
import { verifyEmail } from '../service/email/verify-email.js';
import { requestEmailChange } from '../service/email/request-email-change.js';
import { confirmEmailChange } from '../service/email/confirm-email-change.js';
import { type IdentityOs, type IdentityRouterDeps } from './shared.js';

export function emailRouter(os: IdentityOs, { identity }: IdentityRouterDeps) {
  return {
    sendEmailVerification: os.sendEmailVerification.handler(({ input, context }) =>
      sendEmailVerification(identity, input, context.request.headers),
    ),

    verifyEmail: os.verifyEmail.handler(({ input, context }) =>
      verifyEmail(identity, input, context.request.headers, context.resHeaders),
    ),

    requestEmailChange: os.requestEmailChange.handler(({ input, context }) =>
      requestEmailChange(identity, input, context.request.headers, context.resHeaders),
    ),

    confirmEmailChange: os.confirmEmailChange.handler(({ input, context }) =>
      confirmEmailChange(identity, input, context.request.headers, context.resHeaders),
    ),
  };
}
