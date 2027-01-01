import { eq, sql } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import { DRIZZLE } from '@openora/core/server';
import { rgLimitVersion } from '@openora/core/compliance/schema';
import { session } from '@openora/core/pam/schema/identity';
import { ledgerSessionLimit } from '@openora/core/wallet/schema';
import type { E2e } from '../../index.js';

export async function playFor({ app }: E2e, userId: Uuid, minutes: number): Promise<void> {
  const { db } = app.container.get(DRIZZLE);
  const shift = sql`interval '1 minute' * ${minutes}`;
  await db
    .update(session)
    .set({ createdAt: sql`${session.createdAt} - ${shift}` })
    .where(eq(session.userId, userId));
  await db
    .update(rgLimitVersion)
    .set({ sessionStartedAt: sql`${rgLimitVersion.sessionStartedAt} - ${shift}` })
    .where(eq(rgLimitVersion.userId, userId));
  await db
    .update(ledgerSessionLimit)
    .set({ startedAt: sql`${ledgerSessionLimit.startedAt} - ${shift}` })
    .where(eq(ledgerSessionLimit.userId, userId));
}
