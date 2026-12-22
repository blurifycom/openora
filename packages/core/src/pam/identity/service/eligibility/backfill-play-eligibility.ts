import type { PlayEligibilityProjectionPort, User } from '@openora/core/contracts';
import type { DrizzleDb } from '@openora/core/server';
import { playEligibilityPage } from './play-eligibility-page.js';

export async function backfillPlayEligibility(
  db: DrizzleDb,
  projection: PlayEligibilityProjectionPort,
  { batchSize = 500, signal }: { batchSize?: number; signal?: AbortSignal } = {},
): Promise<number> {
  const writeFrom = async (after: User['id'] | null, written: number): Promise<number> => {
    signal?.throwIfAborted();
    const snapshots = await playEligibilityPage(db, after, batchSize);
    if (snapshots.length === 0) {
      return written;
    }
    const total = written + (await projection.reconcile(snapshots));
    return writeFrom(snapshots.at(-1)?.userId ?? null, total);
  };
  return writeFrom(null, 0);
}
