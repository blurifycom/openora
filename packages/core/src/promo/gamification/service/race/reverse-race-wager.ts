import { eq, and, gt, isNull, asc, sql } from 'drizzle-orm';
import type { WagerReversalArgs } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { promoRaceRoundWager, promoRace, promoRaceWager } from '../../schema/index.js';
import { roundReversal } from '../shared/round-reversal.js';

export async function reverseRaceWager(tx: DrizzleTx, args: WagerReversalArgs): Promise<void> {
  const rounds = await tx
    .select({
      id: promoRaceRoundWager.id,
      raceId: promoRaceRoundWager.raceId,
      stake: promoRaceRoundWager.stake,
      wagered: promoRaceRoundWager.wagered,
    })
    .from(promoRaceRoundWager)
    .innerJoin(promoRace, eq(promoRace.id, promoRaceRoundWager.raceId))
    .where(
      and(
        eq(promoRaceRoundWager.userId, args.userId),
        eq(promoRaceRoundWager.providerName, args.round.providerName),
        eq(promoRaceRoundWager.currency, args.currency),
        eq(promoRaceRoundWager.externalRoundId, args.round.externalRoundId),
        gt(promoRaceRoundWager.stake, '0'),
        isNull(promoRace.closedAt),
      ),
    )
    .orderBy(asc(promoRaceRoundWager.raceId))
    .for('update', { of: promoRaceRoundWager });

  for (const round of rounds) {
    const reversed = roundReversal(round, args.realAmount);
    await tx
      .update(promoRaceRoundWager)
      .set({
        stake: sql`${promoRaceRoundWager.stake} - ${reversed.stake}::numeric`,
        wagered: sql`${promoRaceRoundWager.wagered} - ${reversed.wagered}::numeric`,
      })
      .where(eq(promoRaceRoundWager.id, round.id));
    await tx
      .update(promoRaceWager)
      .set({
        wagered: sql`GREATEST(0, ${promoRaceWager.wagered} - ${reversed.wagered}::numeric)`,
        updatedAt: sql`now()`,
      })
      .where(and(eq(promoRaceWager.raceId, round.raceId), eq(promoRaceWager.userId, args.userId)));
  }
}
