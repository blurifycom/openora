import { sql } from 'drizzle-orm';
import type { WagerTrackingArgs, WagerTrackingWalletCredit } from '@openora/core/contracts';
import { type DrizzleTx, moneyCompare } from '@openora/core/server';
import { promoRaceRoundWager } from '../../schema/index.js';
import { SETTLED_PRODUCT } from '../shared/settled-product.js';
import type { RaceDeps, OpenRace } from './race.types.js';
import { addToRaceStanding } from './add-to-race-standing.js';
import { convertToRaceCurrency } from './convert-to-race-currency.js';
import { ROUND_KEY } from './round-key.js';
import { countsProduct } from './counts-product.js';
import { openRaceRows } from './open-race-rows.js';

async function findOpenRaces(tx: DrizzleTx, at: Date, product: string): Promise<OpenRace[]> {
  return (await openRaceRows(tx, at)).filter(countsProduct(product));
}

export async function recordRaceWager(
  deps: RaceDeps,
  tx: DrizzleTx,
  args: WagerTrackingArgs,
): Promise<WagerTrackingWalletCredit[]> {
  if (args.context.product === SETTLED_PRODUCT || moneyCompare(args.realAmount, '0') <= 0) {
    return [];
  }
  for (const race of await findOpenRaces(tx, new Date(), args.context.product)) {
    const amount = await convertToRaceCurrency(deps, tx, args, race);
    if (amount === null) {
      continue;
    }
    await addToRaceStanding(tx, race, args.userId, amount);
    if (args.round) {
      await tx
        .insert(promoRaceRoundWager)
        .values({
          raceId: race.id,
          userId: args.userId,
          providerName: args.round.providerName,
          currency: args.currency,
          externalRoundId: args.round.externalRoundId,
          stake: args.realAmount,
          wagered: amount,
        })
        .onConflictDoUpdate({
          target: ROUND_KEY,
          set: {
            stake: sql`${promoRaceRoundWager.stake} + ${args.realAmount}::numeric`,
            wagered: sql`${promoRaceRoundWager.wagered} + ${amount}::numeric`,
          },
        });
    }
  }
  return [];
}
