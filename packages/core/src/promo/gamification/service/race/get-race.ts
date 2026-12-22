import { eq } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import type { Race } from '../../contract/index.js';
import { promoRace } from '../../schema/index.js';
import { RACE_COLUMNS, toRace } from './race.mappers.js';
import type { RaceAdminDeps } from '../shared/deps.js';
import { RaceNotFoundError } from './race.errors.js';

export async function getRace(deps: RaceAdminDeps, raceId: Uuid): Promise<Race> {
  const [row] = await deps.drizzle.db
    .select(RACE_COLUMNS)
    .from(promoRace)
    .where(eq(promoRace.id, raceId));
  if (!row) {
    throw new RaceNotFoundError(raceId);
  }
  return toRace(row);
}
