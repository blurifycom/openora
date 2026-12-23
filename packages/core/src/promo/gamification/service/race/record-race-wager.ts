import { sql } from 'drizzle-orm';
import type { WagerTrackingArgs, WagerTrackingWalletCredit } from '@openora/core/contracts';
import { type DrizzleTx, foldAsync, moneyCompare } from '@openora/core/server';
import { promoRaceRoundWager } from '../../schema/index.js';
import { SETTLED_PRODUCT } from '../shared/settled-product.js';
import type { RaceDeps, OpenRace } from './race.types.js';
import { addToRaceStandings, type RaceAmount } from './add-to-race-standings.js';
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
  const races = await findOpenRaces(tx, new Date(), args.context.product);
  const wagers = await foldAsync(races, {
    seed: [] as RaceAmount[],
    step: async (counted, race) => {
      const amount = await convertToRaceCurrency(deps, tx, args, race);
      return amount === null ? counted : [...counted, { race, amount }];
    },
  });
  if (wagers.length === 0) {
    return [];
  }
  await addToRaceStandings(tx, args.userId, wagers);
  const { round } = args;
  if (round) {
    await tx
      .insert(promoRaceRoundWager)
      .values(
        wagers.map(({ race, amount }) => ({
          raceId: race.id,
          userId: args.userId,
          providerName: round.providerName,
          currency: args.currency,
          externalRoundId: round.externalRoundId,
          stake: args.realAmount,
          wagered: amount,
        })),
      )
      .onConflictDoUpdate({
        target: ROUND_KEY,
        set: {
          stake: sql`${promoRaceRoundWager.stake} + excluded.stake`,
          wagered: sql`${promoRaceRoundWager.wagered} + excluded.wagered`,
        },
      });
  }
  return [];
}
