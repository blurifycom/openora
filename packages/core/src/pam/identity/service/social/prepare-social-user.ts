import { sql, inArray } from 'drizzle-orm';
import type { SocialSignInError } from '@openora/core/contracts';
import { type SocialServerContext, getCurrentClientMeta } from '@openora/core/server';
import { user } from '../../schema/index.js';
import type { IdentityDeps } from '../shared/deps.js';
import { identityLogger } from '../shared/identity-logger.js';
import { generateSocialUsername } from './generate-social-username.js';
import { parseSocialContext } from './parse-social-context.js';

async function takenUsernames(deps: IdentityDeps, candidates: readonly string[]) {
  const rows = await deps.drizzle.db
    .select({ username: sql<string>`lower(${user.username})` })
    .from(user)
    .where(
      inArray(
        sql`lower(${user.username})`,
        candidates.map((candidate) => candidate.toLowerCase()),
      ),
    );
  return new Set(rows.map((row) => row.username));
}

export async function prepareSocialUser(
  deps: IdentityDeps,
  {
    serverContext,
  }: {
    serverContext: SocialServerContext;
  },
): Promise<{ username: string } | { refused: SocialSignInError }> {
  if (
    !parseSocialContext(serverContext) ||
    !deps.platformConfig?.registration ||
    !deps.playerProvisioning
  ) {
    return { refused: 'registration_unavailable' };
  }
  const geo = deps.geoCheck ? await deps.geoCheck.checkAccess(getCurrentClientMeta().ip) : null;
  if (geo && !geo.allowed) {
    return { refused: 'registration_unavailable' };
  }
  const username = await generateSocialUsername({
    operatorReserved: deps.platformConfig.reservedUsernames ?? [],
    takenAmong: (candidates) => takenUsernames(deps, candidates),
  });
  if (!username) {
    identityLogger.warn('every generated social sign-up username is reserved or taken');
    return { refused: 'unknown' };
  }
  return { username };
}
