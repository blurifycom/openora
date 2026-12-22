import { parseCookies } from 'better-auth/cookies';
import type { IdentityDeps } from '../shared/deps.js';

function twoFactorPendingCookieValue(headers: Headers, cookieName: string): string | undefined {
  const cookieHeader = headers.get('cookie');
  if (!cookieHeader) {
    return undefined;
  }
  for (const [name, value] of parseCookies(cookieHeader)) {
    if (name === cookieName) {
      return value;
    }
  }
  return undefined;
}

export async function twoFactorPendingCookie(deps: IdentityDeps, headers: Headers) {
  const { name } = (await deps.auth.$context).createAuthCookie('two_factor');
  return twoFactorPendingCookieValue(headers, name);
}
