import { eq } from 'drizzle-orm';
import { type PlayerRegistrationRecord, type User, resolveTimezone } from '@openora/core/contracts';
import { player, playerAcquisition } from '../schema/index.js';
import type { ProfileDeps } from './get-profile.service.js';

export async function createPlayerForRegistration(
  deps: ProfileDeps,
  { userId, acquisition, ...consent }: PlayerRegistrationRecord,
  onCreated?: (tx: unknown, playerId: string) => Promise<void>,
) {
  return deps.drizzle.db.transaction(async (tx) => {
    const [inserted] = await tx
      .insert(player)
      .values({ userId, ...consent })
      .onConflictDoNothing({ target: player.userId })
      .returning({ id: player.id });
    if (!inserted) {
      return { created: false };
    }
    if (acquisition) {
      await tx.insert(playerAcquisition).values({
        playerId: inserted.id,
        params: acquisition.params,
        firstSeenAt: acquisition.firstSeenAt ? new Date(acquisition.firstSeenAt) : null,
        landingHost: acquisition.landingHost ?? null,
      });
      await deps.audit.recordInTransaction(tx, {
        actorId: userId,
        actorType: 'player',
        action: 'player.acquisition.recorded',
        resourceType: 'player',
        resourceId: inserted.id,
        after: {
          paramKeys: Object.keys(acquisition.params).toSorted(),
          firstSeenAt: acquisition.firstSeenAt ?? null,
          landingHost: acquisition.landingHost ?? null,
        },
        ip: consent.registrationIp,
        userAgent: consent.registrationUserAgent,
      });
    }
    await onCreated?.(tx, inserted.id);
    return { created: true, playerId: inserted.id };
  });
}

export async function recordPlayerTimezone(
  deps: ProfileDeps,
  userId: User['id'],
  timezone: string,
): Promise<void> {
  const resolved = resolveTimezone(timezone);
  if (!resolved) {
    return;
  }
  await deps.drizzle.db
    .update(player)
    .set({ timezone: resolved, timezoneUpdatedAt: new Date() })
    .where(eq(player.userId, userId));
}
