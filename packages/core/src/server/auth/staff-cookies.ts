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

export function staffHostOnlyCookies(cookieDomain: string): BetterAuthPlugin {
  return {
    id: 'staff-host-only-cookies',
    hooks: {
      after: [
        {
          matcher: () => true,
          handler: createAuthMiddleware(async (ctx) => {
            const newSession = ctx.context.newSession;
            const user = newSession?.user ?? ctx.context.session?.user;
            const role = user && userRole(user);
            if (!isStaffRole(role)) {
              return;
            }
            const { authCookies } = ctx.context;
            const responseHeaders = ctx.context.responseHeaders;
            if (responseHeaders) {
              const rewritten = hostOnlyStaffCookies(
                role,
                responseHeaders.getSetCookie(),
                new Set(Object.values(authCookies).map(({ name }) => name)),
              );
              responseHeaders.delete('set-cookie');
              for (const setCookie of rewritten) {
                responseHeaders.append('set-cookie', setCookie);
              }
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
