import { sql, eq } from 'drizzle-orm';
import { type User, MINUTE_MS, SportsbookProviderSessionSchema } from '@openora/core/contracts';
import { findOneOrThrow } from '@openora/core/server';
import type { IssueSportsbookSessionInput, SportsbookSession } from '../../contract/index.js';
import { sportsbookSession } from '../../schema/index.js';
import { readConfig } from '../config/read-config.js';
import { isPlayerRestricted } from '../shared/is-player-restricted.js';
import { locks } from '../shared/locks.js';
import { findRegion } from './find-region.js';
import { logger } from './logger.js';
import { revokeAtProvider } from './revoke-at-provider.js';
import {
  SportsbookUnavailableError,
  SportsbookGeoRestrictedError,
  SportsbookCurrencyNotOfferedError,
  SportsbookPlayerBlockedError,
  SportsbookSessionNotFoundError,
  SportsbookProviderUnavailableError,
} from './session.errors.js';
import type { SessionDeps } from './session.types.js';

export async function issueSportsbookSession(
  deps: SessionDeps,
  userId: User['id'],
  input: IssueSportsbookSessionInput,
  ipAddress: string | null,
): Promise<SportsbookSession> {
  const provider = deps.provider;
  const region = await findRegion(deps, ipAddress);
  if (!provider || !region.available) {
    throw region.available || region.reason === 'unavailable'
      ? new SportsbookUnavailableError()
      : new SportsbookGeoRestrictedError();
  }
  const { countryCode } = region;
  const currency = input.currency.toUpperCase();

  const session = await deps.drizzle.db.transaction(async (tx) => {
    await locks.lockConfig(tx, 'shared');
    await locks.lockPlayer(tx, userId);
    const config = await readConfig(deps.config, tx);
    if (!config.enabled || config.suspended) {
      throw new SportsbookUnavailableError();
    }
    if (!config.currencies.some((c) => c.currency === currency)) {
      throw new SportsbookCurrencyNotOfferedError(currency);
    }
    if (config.blockedCountries.includes(countryCode)) {
      throw new SportsbookGeoRestrictedError();
    }
    const refusal = await deps.playEligibility.checkPlay(userId, tx);
    if (refusal) {
      throw new SportsbookPlayerBlockedError(refusal);
    }
    const browseOnly = await isPlayerRestricted(tx, userId);
    const rows = await tx
      .insert(sportsbookSession)
      .values({
        userId,
        provider: provider.name,
        currency,
        countryCode,
        expiresAt: new Date(Date.now() + config.sessionTtlMinutes * MINUTE_MS),
      })
      .returning();
    return {
      ...findOneOrThrow(rows, new SportsbookSessionNotFoundError(userId)),
      browseOnly,
    };
  });

  const expiresAt = session.expiresAt.toISOString();
  let opened;
  try {
    opened = SportsbookProviderSessionSchema.parse(
      await provider.issueSession({
        sessionId: session.id,
        userId,
        currency,
        countryCode,
        expiresAt,
        ...(input.locale === undefined ? {} : { locale: input.locale }),
      }),
    );
  } catch (err) {
    logger.warn({ err, sessionId: session.id }, 'sportsbook: provider refused to open a session');
    try {
      await deps.drizzle.db
        .update(sportsbookSession)
        .set({ revokedAt: sql`coalesce(${sportsbookSession.revokedAt}, now())` })
        .where(eq(sportsbookSession.id, session.id));
      await revokeAtProvider(deps, userId, [session.id]);
    } catch (revokeErr) {
      logger.warn(
        { err: revokeErr, sessionId: session.id },
        'sportsbook: revoking a session the provider refused failed',
      );
    }
    throw new SportsbookProviderUnavailableError();
  }
  const [current] = await deps.drizzle.db
    .update(sportsbookSession)
    .set({ providerOpenedAt: sql`now()` })
    .where(eq(sportsbookSession.id, session.id))
    .returning({ revokedAt: sportsbookSession.revokedAt });
  if (current?.revokedAt !== null) {
    await revokeAtProvider(deps, userId, [session.id]);
    throw new SportsbookProviderUnavailableError();
  }
  return {
    sessionId: session.id,
    token: opened.token,
    launchUrl: opened.launchUrl ?? null,
    currency,
    expiresAt,
    browseOnly: session.browseOnly,
  };
}
