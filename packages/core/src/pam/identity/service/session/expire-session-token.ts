import { eq } from 'drizzle-orm';
import { session } from '../../schema/index.js';
import type { IdentityDeps } from '../shared/deps.js';

export const SESSION_DURATION_IN_SECONDS = 30 * 24 * 60 * 60;

export async function expireSessionToken(deps: IdentityDeps, token: string | null | undefined) {
  if (token) {
    await deps.drizzle.db
      .update(session)
      .set({ expiresAt: new Date() })
      .where(eq(session.token, token));
  }
}
