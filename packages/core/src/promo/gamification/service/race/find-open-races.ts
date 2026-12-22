import type { DrizzleTx } from '@openora/core/server';
import { countsProduct } from './counts-product.js';
import { openRaceRows } from './open-race-rows.js';
import type { OpenRace } from './race.types.js';

export async function findOpenRaces(tx: DrizzleTx, at: Date, product: string): Promise<OpenRace[]> {
  return (await openRaceRows(tx, at)).filter(countsProduct(product));
}
