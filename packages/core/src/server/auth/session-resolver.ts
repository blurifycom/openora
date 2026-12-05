import { createToken, type Token } from '@openora/core/contracts';
import type { DrizzleService } from '../db/index.js';
import { createAuth, type Auth } from './auth.js';
import { userRole } from './staff-cookies.js';

export const AUTH_SESSION: Token<SessionResolver> = createToken('AUTH_SESSION');

export class SessionResolver {
  readonly auth: Auth;

  constructor(
    drizzle: DrizzleService,
    { schema, readOnly = false }: { schema?: Record<string, unknown>; readOnly?: boolean } = {},
  ) {
    this.auth = createAuth({
      db: drizzle.db,
      ...(schema ? { schema } : {}),
      readOnlySessions: readOnly,
    });
  }

  async resolveUserId(headers: Headers): Promise<string | undefined> {
    return (await this.resolveSession(headers))?.userId;
  }

  async resolveSession(
    headers: Headers,
  ): Promise<
    { userId: string; sessionId?: string | undefined; role?: string | undefined } | undefined
  > {
    const resolved = await this.auth.api.getSession({ headers });
    const userId = resolved?.user?.id;
    return userId
      ? { userId, sessionId: resolved?.session?.id, role: userRole(resolved.user) }
      : undefined;
  }
}
