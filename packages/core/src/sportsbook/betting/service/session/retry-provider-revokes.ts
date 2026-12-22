import { and, eq, isNotNull, isNull, gt, sql, asc } from 'drizzle-orm';
import { mapConcurrent } from '@openora/core/server';
import { SPORTSBOOK_RECONCILE_BATCH } from '../../contract/index.js';
import { sportsbookSession } from '../../schema/index.js';
import { PROVIDER_REVOKE_CONCURRENCY } from './revoke-at-provider.js';
import { revokeOneAtProvider } from './revoke-one-at-provider.js';
import type { SportsbookSessionDeps } from './session.types.js';

export async function retryProviderRevokes(deps: SportsbookSessionDeps): Promise<number> {
  const provider = deps.provider;
  if (!provider?.revokeSession) {
    return 0;
  }
  const pending = await deps.drizzle.db
    .select({ id: sportsbookSession.id, userId: sportsbookSession.userId })
    .from(sportsbookSession)
    .where(
      and(
        eq(sportsbookSession.provider, provider.name),
        isNotNull(sportsbookSession.revokedAt),
        isNull(sportsbookSession.providerRevokedAt),
        gt(sportsbookSession.expiresAt, new Date()),
      ),
    )
    .orderBy(
      sql`${sportsbookSession.providerRevokeAttemptedAt} ASC NULLS FIRST`,
      asc(sportsbookSession.expiresAt),
      asc(sportsbookSession.id),
    )
    .limit(SPORTSBOOK_RECONCILE_BATCH);
  await mapConcurrent(pending, PROVIDER_REVOKE_CONCURRENCY, (row) =>
    revokeOneAtProvider(deps, row.userId, row.id),
  );
  return pending.length;
}
