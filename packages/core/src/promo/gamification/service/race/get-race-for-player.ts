import { eq, count } from 'drizzle-orm';
import { type Uuid, leaderboardNamesOf } from '@openora/core/contracts';
import type { RaceForPlayer, RaceLeaderboardEntry } from '../../contract/index.js';
import { promoRace, promoRaceWager } from '../../schema/index.js';
import { RACE_COLUMNS, toRace } from './race.mappers.js';
import type { RaceDeps } from '../shared/deps.js';
import { amountToNextPaidPosition } from './amount-to-next-paid-position.js';
import { maskUsername } from './mask-username.js';
import { RACE_STANDING_ORDER } from './race-standing-order.js';
import { RaceNotFoundError } from './race.errors.js';

const INCOGNITO = 'Incognito';

const LEADERBOARD_CAP = 100;

export async function getRaceForPlayer(
  deps: RaceDeps,
  raceId: Uuid,
  userId: Uuid,
): Promise<RaceForPlayer> {
  const [row] = await deps.drizzle.db
    .select(RACE_COLUMNS)
    .from(promoRace)
    .where(eq(promoRace.id, raceId));
  if (!row) {
    throw new RaceNotFoundError(raceId);
  }
  const race = toRace(row);

  const [ranked, [counted]] = await Promise.all([
    deps.drizzle.db
      .select({
        userId: promoRaceWager.userId,
        wagered: promoRaceWager.wagered,
      })
      .from(promoRaceWager)
      .where(eq(promoRaceWager.raceId, raceId))
      .orderBy(...RACE_STANDING_ORDER)
      .limit(LEADERBOARD_CAP),
    deps.drizzle.db
      .select({ n: count() })
      .from(promoRaceWager)
      .where(eq(promoRaceWager.raceId, raceId)),
  ]);

  const names = await leaderboardNamesOf(
    deps.identity,
    ranked.map((row) => row.userId),
  );
  const named = ranked.flatMap((row) => {
    const name = names.get(row.userId);
    return name ? [{ ...row, ...name }] : [];
  });
  const entries: RaceLeaderboardEntry[] = named.map((row, index) => ({
    userId: row.userId,
    username:
      row.userId === userId
        ? row.username
        : row.hideUsername
          ? INCOGNITO
          : maskUsername(row.username),
    wagered: row.wagered,
    position: index + 1,
  }));

  const ownIndex = entries.findIndex((entry) => entry.userId === userId);
  const ownEntry = ownIndex === -1 ? null : entries[ownIndex];
  const own =
    ownEntry === null || ownEntry === undefined
      ? { userId, wagered: '0', position: null, amountToNextPaidPosition: null }
      : {
          userId,
          wagered: ownEntry.wagered,
          position: ownEntry.position,
          amountToNextPaidPosition: amountToNextPaidPosition(
            race.positions.length,
            entries,
            ownIndex,
          ),
        };

  return {
    race,
    podium: entries.slice(0, 3),
    leaderboard: entries.slice(3),
    own,
    participants: Number(counted?.n ?? 0),
  };
}
