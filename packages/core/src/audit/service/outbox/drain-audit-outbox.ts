import type { DrizzleDb } from '@openora/core/server';
import { shipAuditBatch, SHIP_BATCH_SIZE } from './ship-audit-batch.js';

export async function drainAuditOutbox(db: DrizzleDb, chainDb: DrizzleDb = db): Promise<void> {
  for (;;) {
    if ((await shipAuditBatch(db, { wait: true, chainDb })) !== SHIP_BATCH_SIZE) {
      return;
    }
  }
}
