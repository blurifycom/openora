import type { IdentityDeps } from '../shared/deps.js';
import { identityLogger } from '../shared/identity-logger.js';

export function adminPasswordResetMarkerKey(email: string): string {
  return `admin-password-reset:${email.toLowerCase()}`;
}

export async function isAdminPasswordReset(deps: IdentityDeps, email: string): Promise<boolean> {
  if (!deps.cache) {
    return false;
  }
  const key = adminPasswordResetMarkerKey(email);
  try {
    const isAdmin = (await deps.cache.get<boolean>(key)) === true;
    if (isAdmin) {
      await deps.cache.delete(key);
    }
    return isAdmin;
  } catch (err) {
    identityLogger.warn({ err }, 'admin password reset marker cache read failed');
    return false;
  }
}
