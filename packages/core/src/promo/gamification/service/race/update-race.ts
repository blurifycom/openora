import { eq } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import type { UpdateRaceInput, Race } from '../../contract/index.js';
import { promoRace } from '../../schema/index.js';
import { RACE_COLUMNS, toRace } from './race.mappers.js';
import type { RaceAdminDeps } from '../shared/deps.js';
import { assertPositionsAffordable } from './assert-positions-affordable.js';
import { RaceNotFoundError, RaceClosedError } from './race.errors.js';

export async function updateRace(
  deps: RaceAdminDeps,
  adminId: Uuid,
  input: UpdateRaceInput,
): Promise<Race> {
  const { raceId, ...fields } = input;
  assertPositionsAffordable(fields.prizePool, fields.positions);
  return deps.drizzle.db.transaction(async (tx) => {
    const [locked] = await tx
      .select(RACE_COLUMNS)
      .from(promoRace)
      .where(eq(promoRace.id, raceId))
      .for('no key update');
    if (!locked) {
      throw new RaceNotFoundError(raceId);
    }
    if (locked.closedAt !== null) {
      throw new RaceClosedError();
    }
    const before = toRace(locked);
    const [updated] = await tx
      .update(promoRace)
      .set({
        ...fields,
        startAt: new Date(fields.startAt),
        endAt: new Date(fields.endAt),
        updatedBy: adminId,
      })
      .where(eq(promoRace.id, raceId))
      .returning(RACE_COLUMNS);
    if (!updated) {
      throw new Error('race update returned no row');
    }
    const after = toRace(updated);
    await deps.audit.recordInTransaction(tx, {
      actorId: adminId,
      actorType: 'admin',
      action: 'promo.race.updated',
      resourceType: 'promo_race',
      resourceId: raceId,
      before,
      after,
    });
    return after;
  });
}
