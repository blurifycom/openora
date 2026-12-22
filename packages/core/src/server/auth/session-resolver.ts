import { createToken, type Token } from '@openora/core/contracts';
import type { DrizzleService } from '../db/index.js';
import { createAuth, type Auth } from './auth.js';
import { userRole } from './permissions.js';

export const AUTH_SESSION: Token<SessionResolver> = createToken('AUTH_SESSION');

type SessionResolverDeps = {
  auth: Auth;
};

async function resolveUserId(
  deps: SessionResolverDeps,
  headers: Headers,
): Promise<string | undefined> {
  return (await resolveSession(deps, headers))?.userId;
}

async function resolveSession(
  deps: SessionResolverDeps,
  headers: Headers,
): Promise<
  { userId: string; sessionId?: string | undefined; role?: string | undefined } | undefined
> {
  const resolved = await deps.auth.api.getSession({ headers });
  const userId = resolved?.user?.id;
  return userId
    ? { userId, sessionId: resolved?.session?.id, role: userRole(resolved.user) }
    : undefined;
}

export function createSessionResolver(
  drizzle: DrizzleService,
  { schema, readOnly = false }: { schema?: Record<string, unknown>; readOnly?: boolean } = {},
) {
  const deps: SessionResolverDeps = {
    auth: createAuth({
      db: drizzle.db,
      ...(schema ? { schema } : {}),
      readOnlySessions: readOnly,
    }),
  };
  return {
    auth: deps.auth,
    resolveUserId: (headers: Headers) => resolveUserId(deps, headers),
    resolveSession: (headers: Headers) => resolveSession(deps, headers),
  };
}

export type SessionResolver = ReturnType<typeof createSessionResolver>;
