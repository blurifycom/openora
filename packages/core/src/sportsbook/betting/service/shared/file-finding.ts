import { sql } from 'drizzle-orm';
import type { DrizzleDb, DrizzleTx } from '@openora/core/server';
import type { SportsbookFindingKind } from '../../contract/index.js';
import { type SportsbookFindingRow, sportsbookReconciliationFinding } from '../../schema/index.js';

export type SportsbookFindingArgs = {
  kind: SportsbookFindingKind;
  dedupeKey: string;
  provider?: string | null;
  betId?: SportsbookFindingRow['betId'];
  userId?: SportsbookFindingRow['userId'];
  detail?: Record<string, unknown>;
};

export async function fileFinding(
  db: DrizzleDb | DrizzleTx,
  { kind, dedupeKey, provider, betId, userId, detail }: SportsbookFindingArgs,
): Promise<void> {
  await db
    .insert(sportsbookReconciliationFinding)
    .values({
      kind,
      dedupeKey,
      provider: provider ?? null,
      betId: betId ?? null,
      userId: userId ?? null,
      detail: detail ?? {},
    })
    .onConflictDoNothing({
      target: sportsbookReconciliationFinding.dedupeKey,
      where: sql`${sportsbookReconciliationFinding.status} = 'open'`,
    });
}
