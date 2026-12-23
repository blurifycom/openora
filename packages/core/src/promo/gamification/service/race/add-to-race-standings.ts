import { sql } from 'drizzle-orm';
import type { SettledWagerArgs } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { promoRaceWager } from '../../schema/index.js';
import type { OpenRace } from './race.types.js';

export type RaceAmount = { race: OpenRace; amount: string };

export async function addToRaceStandings(
  tx: DrizzleTx,
  userId: SettledWagerArgs['userId'],
  wagers: readonly RaceAmount[],
): Promise<void> {
  await tx
    .insert(promoRaceWager)
    .values(
      wagers.map(({ race, amount }) => ({
        raceId: race.id,
        userId,
        currency: race.currency,
        wagered: amount,
      })),
    )
    .onConflictDoUpdate({
      target: [promoRaceWager.raceId, promoRaceWager.userId],
      set: {
        wagered: sql`${promoRaceWager.wagered} + excluded.wagered`,
        updatedAt: sql`now()`,
      },
    });
}
