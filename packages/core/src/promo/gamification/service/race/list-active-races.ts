import { and, lte, gt, isNull, asc } from 'drizzle-orm';
import type { Race } from '../../contract/index.js';
import { promoRace } from '../../schema/index.js';
import { RACE_COLUMNS, toRace } from './race.mappers.js';
import type { RaceDeps } from '../shared/deps.js';

export async function listActiveRaces(deps: RaceDeps, now: Date): Promise<Race[]> {
  const rows = await deps.drizzle.db
    .select(RACE_COLUMNS)
    .from(promoRace)
    .where(and(lte(promoRace.startAt, now), gt(promoRace.endAt, now), isNull(promoRace.closedAt)))
    .orderBy(asc(promoRace.endAt));
  return rows.map(toRace);
}
