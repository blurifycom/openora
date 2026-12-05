import type { BetterAuthPlugin } from 'better-auth';
import { createAuthMiddleware } from 'better-auth/api';

export function userRole(user: object): string | undefined {
  return 'role' in user && typeof user.role === 'string' ? user.role : undefined;
}

export function isStaffRole(role: string | undefined): boolean {
  return role !== undefined && role !== 'player';
}

const DOMAIN_ATTRIBUTE = /;\s*domain=[^;]*/gi;

const cookieName = (setCookie: string) => setCookie.slice(0, setCookie.indexOf('=')).trim();

export function hostOnlyStaffCookies(
  role: string | undefined,
  setCookies: readonly string[],
  authCookieNames: ReadonlySet<string>,
): string[] {
  if (!isStaffRole(role)) {
    return [...setCookies];
  }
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
            if (responseHeaders) {
              replaceSetCookies(
                responseHeaders,
                withHostOnlyAuthCookieDeletions(
                  responseHeaders.getSetCookie(),
                  authCookieNames,
                  cookieDomain,
                ),
              );
            }
            const newSession = ctx.context.newSession;
            const user = newSession?.user ?? ctx.context.session?.user;
            const role = user && userRole(user);
            if (!isStaffRole(role)) {
              return;
            }
            if (responseHeaders) {
              replaceSetCookies(
                responseHeaders,
                hostOnlyStaffCookies(role, responseHeaders.getSetCookie(), authCookieNames),
              );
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
