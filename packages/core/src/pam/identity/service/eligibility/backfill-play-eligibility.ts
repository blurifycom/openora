import type { PlayEligibilityProjectionPort, User } from '@openora/core/contracts';
import type { DrizzleDb } from '@openora/core/server';
import { playEligibilityPage } from './play-eligibility-page.js';

export async function backfillPlayEligibility(
  db: DrizzleDb,
  projection: PlayEligibilityProjectionPort,
  { batchSize = 500, signal }: { batchSize?: number; signal?: AbortSignal } = {},
): Promise<number> {
  let written = 0;
  let after: User['id'] | null = null;
  for (;;) {
    signal?.throwIfAborted();
    const snapshots = await playEligibilityPage(db, after, batchSize);
    if (snapshots.length === 0) {
      return written;
    }
    written += await projection.reconcile(snapshots);
    after = snapshots.at(-1)?.userId ?? null;
  }
}
