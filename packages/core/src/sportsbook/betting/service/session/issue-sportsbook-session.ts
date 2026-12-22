import { sql, eq } from 'drizzle-orm';
import {
  type User,
  type SportsbookProvider,
  type SportsbookProviderSessionArgs,
  MINUTE_MS,
  SportsbookProviderSessionSchema,
} from '@openora/core/contracts';
import { type DrizzleTx, findOneOrThrow } from '@openora/core/server';
import type { IssueSportsbookSessionInput, SportsbookSession } from '../../contract/index.js';
import { sportsbookSession } from '../../schema/index.js';
import { readConfig } from '../config/read-config.js';
import { isPlayerRestricted } from '../shared/is-player-restricted.js';
import { sportsbookLocks } from '../shared/sportsbook-locks.js';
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
import type { SportsbookSessionDeps } from './session.types.js';

type NewSession = {
  userId: User['id'];
  provider: SportsbookProvider['name'];
  currency: string;
  countryCode: string;
};

async function checkSessionOffer(
  deps: SportsbookSessionDeps,
  tx: DrizzleTx,
  { userId, currency, countryCode }: NewSession,
) {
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
  return config;
}

function insertSession(deps: SportsbookSessionDeps, wanted: NewSession) {
  const { userId } = wanted;
  return deps.drizzle.db.transaction(async (tx) => {
    await sportsbookLocks.lockConfig(tx, 'shared');
    await sportsbookLocks.lockPlayer(tx, userId);
    const config = await checkSessionOffer(deps, tx, wanted);
    const browseOnly = await isPlayerRestricted(tx, userId);
    const rows = await tx
      .insert(sportsbookSession)
      .values({
        ...wanted,
        expiresAt: new Date(Date.now() + config.sessionTtlMinutes * MINUTE_MS),
      })
      .returning();
    return {
      ...findOneOrThrow(rows, new SportsbookSessionNotFoundError(userId)),
      browseOnly,
    };
  });
}

async function revokeRefusedSession(
  deps: SportsbookSessionDeps,
  userId: User['id'],
  sessionId: SportsbookProviderSessionArgs['sessionId'],
) {
  try {
    await deps.drizzle.db
      .update(sportsbookSession)
      .set({ revokedAt: sql`coalesce(${sportsbookSession.revokedAt}, now())` })
      .where(eq(sportsbookSession.id, sessionId));
    await revokeAtProvider(deps, userId, [sessionId]);
  } catch (revokeErr) {
    logger.warn(
      { err: revokeErr, sessionId },
      'sportsbook: revoking a session the provider refused failed',
    );
  }
}

async function openAtProvider(
  deps: SportsbookSessionDeps,
  provider: SportsbookProvider,
  request: SportsbookProviderSessionArgs,
) {
  const { sessionId, userId } = request;
  try {
    return SportsbookProviderSessionSchema.parse(await provider.issueSession(request));
  } catch (err) {
    logger.warn({ err, sessionId }, 'sportsbook: provider refused to open a session');
    await revokeRefusedSession(deps, userId, sessionId);
    throw new SportsbookProviderUnavailableError();
  }
}

async function markProviderOpened(
  deps: SportsbookSessionDeps,
  userId: User['id'],
  sessionId: SportsbookProviderSessionArgs['sessionId'],
) {
  const [current] = await deps.drizzle.db
    .update(sportsbookSession)
    .set({ providerOpenedAt: sql`now()` })
    .where(eq(sportsbookSession.id, sessionId))
    .returning({ revokedAt: sportsbookSession.revokedAt });
  if (current?.revokedAt !== null) {
    await revokeAtProvider(deps, userId, [sessionId]);
    throw new SportsbookProviderUnavailableError();
  }
}

export async function issueSportsbookSession(
  deps: SportsbookSessionDeps,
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

  const session = await insertSession(deps, {
    userId,
    provider: provider.name,
    currency,
    countryCode,
  });
  const expiresAt = session.expiresAt.toISOString();
  const opened = await openAtProvider(deps, provider, {
    sessionId: session.id,
    userId,
    currency,
    countryCode,
    expiresAt,
    ...(input.locale === undefined ? {} : { locale: input.locale }),
  });
  await markProviderOpened(deps, userId, session.id);
  return {
    sessionId: session.id,
    token: opened.token,
    launchUrl: opened.launchUrl ?? null,
    currency,
    expiresAt,
    browseOnly: session.browseOnly,
  };
}
