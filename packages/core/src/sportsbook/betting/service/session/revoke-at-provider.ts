import type { User } from '@openora/core/contracts';
import { mapConcurrent } from '@openora/core/server';
import type { SportsbookSessionRow } from '../../schema/index.js';
import { revokeOneAtProvider } from './revoke-one-at-provider.js';
import type { SportsbookSessionDeps } from './session.types.js';

export const PROVIDER_REVOKE_CONCURRENCY = 4;

export async function revokeAtProvider(
  deps: SportsbookSessionDeps,
  userId: User['id'],
  sessionIds: SportsbookSessionRow['id'][],
): Promise<SportsbookSessionRow['id'][]> {
  const failed = await mapConcurrent(sessionIds, PROVIDER_REVOKE_CONCURRENCY, async (sessionId) =>
    (await revokeOneAtProvider(deps, userId, sessionId)) ? null : sessionId,
  );
  return failed.filter((id) => id !== null);
}
