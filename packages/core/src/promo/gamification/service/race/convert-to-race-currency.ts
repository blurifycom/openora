import type { SettledWagerArgs } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type { RaceDeps } from '../shared/deps.js';
import type { OpenRace } from './race.types.js';

export async function convertToRaceCurrency(
  deps: RaceDeps,
  tx: DrizzleTx,
  args: Pick<SettledWagerArgs, 'userId' | 'currency' | 'realAmount'>,
  race: OpenRace,
): Promise<string | null> {
  if (args.currency === race.currency) {
    return args.realAmount;
  }
  const amount = await deps.rates.convert(args.realAmount, args.currency, race.currency, tx);
  if (amount === null) {
    deps.logger.warn(
      { userId: args.userId, raceId: race.id, from: args.currency, to: race.currency },
      'race wager skipped - no exchange rate',
    );
  }
  return amount;
}
