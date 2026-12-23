import { and, eq } from 'drizzle-orm';
import type { SettledWagerArgs, WagerTrackingWalletCredit } from '@openora/core/contracts';
import { type DrizzleTx, moneyCompare } from '@openora/core/server';
import { promoRaceRoundWager } from '../../schema/index.js';
import type { RaceDeps } from './race.types.js';
import { addToRaceStandings } from './add-to-race-standings.js';
import { convertToRaceCurrency } from './convert-to-race-currency.js';
import { countsProduct } from './counts-product.js';
import { openRaceRows } from './open-race-rows.js';
import { ROUND_KEY } from './round-key.js';

export async function recordRaceSettledWager(
  deps: RaceDeps,
  tx: DrizzleTx,
  args: SettledWagerArgs,
): Promise<WagerTrackingWalletCredit[]> {
  if (moneyCompare(args.realAmount, '0') <= 0) {
    return [];
  }
  const open = await openRaceRows(tx, args.qualifiedAt).for('key share', { skipLocked: true });
  for (const race of open.filter(countsProduct(args.context.product))) {
    const [counted] = await tx
      .select({ stake: promoRaceRoundWager.stake })
      .from(promoRaceRoundWager)
      .where(
        and(
          eq(promoRaceRoundWager.raceId, race.id),
          eq(promoRaceRoundWager.userId, args.userId),
          eq(promoRaceRoundWager.providerName, args.round.providerName),
          eq(promoRaceRoundWager.currency, args.currency),
          eq(promoRaceRoundWager.externalRoundId, args.round.externalRoundId),
        ),
      )
      .for('update');
    if (counted && moneyCompare(counted.stake, '0') > 0) {
      continue;
    }
    const amount = await convertToRaceCurrency(deps, tx, args, race);
    if (amount === null) {
      continue;
    }
    await addToRaceStandings(tx, args.userId, [{ race, amount }]);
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
        set: { stake: args.realAmount, wagered: amount },
      });
  }
  return [];
}
