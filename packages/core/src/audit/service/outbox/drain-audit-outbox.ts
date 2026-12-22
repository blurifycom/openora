import type { DrizzleDb } from '@openora/core/server';
import { shipAuditBatch, SHIP_BATCH_SIZE } from './ship-audit-batch.js';

export async function drainAuditOutbox(db: DrizzleDb, chainDb: DrizzleDb = db): Promise<void> {
  let shipped: number | null;
  do {
    shipped = await shipAuditBatch(db, { wait: true, chainDb });
  } while (shipped === SHIP_BATCH_SIZE);
}
