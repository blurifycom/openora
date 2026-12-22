import { sql } from 'drizzle-orm';
import type { SettledWagerArgs } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { promoRaceWager } from '../../schema/index.js';
import type { OpenRace } from './race.types.js';

export async function addToRaceStanding(
  tx: DrizzleTx,
  race: OpenRace,
  userId: SettledWagerArgs['userId'],
  amount: string,
): Promise<void> {
  await tx
    .insert(promoRaceWager)
    .values({ raceId: race.id, userId, currency: race.currency, wagered: amount })
    .onConflictDoUpdate({
      target: [promoRaceWager.raceId, promoRaceWager.userId],
      set: {
        wagered: sql`${promoRaceWager.wagered} + ${amount}::numeric`,
        updatedAt: sql`now()`,
      },
    });
}
