import type { BetterAuthPlugin } from 'better-auth';
import { createAuthMiddleware } from 'better-auth/api';
import { isStaffRole, userRole } from './permissions.js';

const DOMAIN_ATTRIBUTE = /;\s*domain=[^;]*/gi;

const cookieName = (setCookie: string) => setCookie.slice(0, setCookie.indexOf('=')).trim();

export function hostOnlyStaffCookies(
  setCookies: readonly string[],
  authCookieNames: ReadonlySet<string>,
): string[] {
  return setCookies.map((setCookie) =>
    authCookieNames.has(cookieName(setCookie))
      ? setCookie.replace(DOMAIN_ATTRIBUTE, '')
      : setCookie,
  );
}

const isDeletion = (setCookie: string) => /;\s*max-age=0\s*(;|$)/i.test(setCookie);

const domainValue = (setCookie: string) =>
  /;\s*domain=\.?([^;]*)/i.exec(setCookie)?.[1]?.trim().toLowerCase();

export function withHostOnlyAuthCookieDeletions(
  setCookies: readonly string[],
  authCookieNames: ReadonlySet<string>,
  cookieDomain: string,
): string[] {
  const parentDomain = cookieDomain.replace(/^\./, '').toLowerCase();
  return setCookies.flatMap((setCookie) =>
    authCookieNames.has(cookieName(setCookie)) &&
    isDeletion(setCookie) &&
    domainValue(setCookie) === parentDomain
      ? [setCookie, setCookie.replace(DOMAIN_ATTRIBUTE, '')]
      : [setCookie],
  );
}

const replaceSetCookies = (responseHeaders: Headers, setCookies: readonly string[]) => {
  const current = responseHeaders.getSetCookie();
  if (
    current.length === setCookies.length &&
    current.every((setCookie, index) => setCookie === setCookies[index])
  ) {
    return;
  }
  responseHeaders.delete('set-cookie');
  for (const setCookie of setCookies) {
    responseHeaders.append('set-cookie', setCookie);
  }
};

export function staffHostOnlyCookies(cookieDomain: string): BetterAuthPlugin {
  return {
    id: 'staff-host-only-cookies',
    hooks: {
      after: [
        {
          matcher: () => true,
          handler: createAuthMiddleware(async (ctx) => {
            const { authCookies, responseHeaders } = ctx.context;
            const authCookieNames = new Set(Object.values(authCookies).map(({ name }) => name));
            const newSession = ctx.context.newSession;
            const user = newSession?.user ?? ctx.context.session?.user;
            const staff = isStaffRole(user && userRole(user));
            if (responseHeaders) {
              const withDeletions = withHostOnlyAuthCookieDeletions(
                responseHeaders.getSetCookie(),
                authCookieNames,
                cookieDomain,
              );
              replaceSetCookies(
                responseHeaders,
                staff ? hostOnlyStaffCookies(withDeletions, authCookieNames) : withDeletions,
              );
            }
            if (!staff) {
              return;
            }
            if (newSession) {
              for (const cookie of [
                authCookies.sessionToken,
                authCookies.sessionData,
                authCookies.dontRememberToken,
              ]) {
                ctx.setCookie(cookie.name, '', {
                  ...cookie.attributes,
                  domain: cookieDomain,
                  maxAge: 0,
                });
              }
            }
          }),
        },
      ],
    },
  };
}
