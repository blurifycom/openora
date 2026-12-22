import type { Uuid } from '@openora/core/contracts';
import type { CreateRaceInput, Race } from '../../contract/index.js';
import { promoRace } from '../../schema/index.js';
import { RACE_COLUMNS, toRace } from './race.mappers.js';
import type { RaceAdminDeps } from '../shared/deps.js';
import { assertPositionsAffordable } from './assert-positions-affordable.js';

export async function createRace(
  deps: RaceAdminDeps,
  adminId: Uuid,
  input: CreateRaceInput,
): Promise<Race> {
  assertPositionsAffordable(input.prizePool, input.positions);
  return deps.drizzle.db.transaction(async (tx) => {
    const [created] = await tx
      .insert(promoRace)
      .values({
        ...input,
        startAt: new Date(input.startAt),
        endAt: new Date(input.endAt),
        createdBy: adminId,
        updatedBy: adminId,
      })
      .returning(RACE_COLUMNS);
    if (!created) {
      throw new Error('race insert returned no row');
    }
    const race = toRace(created);
    await deps.audit.recordInTransaction(tx, {
      actorId: adminId,
      actorType: 'admin',
      action: 'promo.race.created',
      resourceType: 'promo_race',
      resourceId: race.id,
      before: null,
      after: race,
    });
    return race;
  });
}
