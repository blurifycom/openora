import { desc } from 'drizzle-orm';
import type { Race } from '../../contract/index.js';
import { promoRace } from '../../schema/index.js';
import { RACE_COLUMNS, toRace } from './race.mappers.js';
import type { RaceAdminDeps } from '../shared/deps.js';

export async function listRaces(deps: RaceAdminDeps): Promise<Race[]> {
  const rows = await deps.drizzle.db
    .select(RACE_COLUMNS)
    .from(promoRace)
    .orderBy(desc(promoRace.startAt));
  return rows.map(toRace);
}
