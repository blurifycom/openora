import { eq } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import { player } from '@openora/core/pam/schema/profile';
import type { DrizzleTx } from '@openora/core/server';

export async function readPlayerCurrency(
  tx: DrizzleTx,
  userId: User['id'],
): Promise<string | null> {
  const [row] = await tx
    .select({ currency: player.currency })
    .from(player)
    .where(eq(player.userId, userId))
    .limit(1);
  return row?.currency ?? null;
}
