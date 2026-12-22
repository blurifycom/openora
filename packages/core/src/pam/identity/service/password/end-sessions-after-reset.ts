import type { User, ClientMeta } from '@openora/core/contracts';
import { endSessionsAfterPasswordReset } from '../session/end-sessions-after-password-reset.js';
import type { IdentityDeps } from '../shared/deps.js';
import { identityLogger } from '../shared/identity-logger.js';

export async function endSessionsAfterReset(
  deps: IdentityDeps,
  userId: User['id'],
  meta: ClientMeta,
) {
  try {
    await endSessionsAfterPasswordReset(deps.sessions, userId, meta);
  } catch (err) {
    identityLogger.error({ err, userId }, 'Ending the sessions after a password reset failed');
  }
}
