import { eq } from 'drizzle-orm';
import {
  type User,
  isAdultDateOfBirth,
  makeRateLimitKey,
  RATE_LIMIT_KEYS,
  resolveTimezone,
  ProfileUpdateDecisionSchema,
} from '@openora/core/contracts';
import { moderateContent, assertRateLimit, type DrizzleTx } from '@openora/core/server';
import { fetchIdentityByUserId, toPlayer } from '../../shared/player-mapper.js';
import { isSameUsername, assertUsernameAllowed } from '../../shared/username.js';
import type { UpdatePlayerProfileInput } from '../contract/index.js';
import { player } from '../schema/index.js';
import type { ProfileDeps } from './get-profile.service.js';
import { phoneMatchesCountryCallingCode } from './phone-country.js';
import {
  BioBlockedError,
  UnderageDateOfBirthError,
  ProfileUserNotFoundError,
  DateOfBirthLockedError,
  PhoneCountryMismatchError,
  ProfileUpdateRefusedError,
} from './profile.errors.js';

const USERNAME_CHANGE_RATE_LIMIT = {
  limit: 5,
  windowMs: 60 * 60 * 1_000,
  onUnavailable: 'deny',
} as const;

export function pickFields<T extends object>(row: T, keys: readonly (keyof T)[]) {
  return Object.fromEntries(
    keys.map((key) => {
      const value = row[key];
      return [key, value instanceof Date ? value.toISOString() : value];
    }),
  );
}

export function pickChanged<T extends object>(row: T, candidate: Partial<T>): Partial<T> {
  const keys = Object.keys(candidate) as (keyof T)[];
  return Object.fromEntries(
    keys
      .filter((key) => candidate[key] !== undefined && candidate[key] !== row[key])
      .map((key) => [key, candidate[key]]),
  ) as Partial<T>;
}

export function moderateBio(bio: string) {
  const result = moderateContent(bio);
  if (!result.ok) {
    throw new BioBlockedError();
  }
  return result.content;
}

type PlayerRow = typeof player.$inferSelect;

async function assertUsernameChange(deps: ProfileDeps, userId: User['id'], username?: string) {
  const identity = await fetchIdentityByUserId(deps.drizzle.db, userId);
  if (!identity) {
    throw new ProfileUserNotFoundError(userId);
  }
  if (username !== undefined && !isSameUsername(username, identity.username)) {
    assertUsernameAllowed(username, deps.reservedUsernames);
    await assertRateLimit(
      deps.limiter,
      makeRateLimitKey(RATE_LIMIT_KEYS.USERNAME_CHANGE, userId),
      USERNAME_CHANGE_RATE_LIMIT,
    );
  }
}

async function lockProfileRow(tx: DrizzleTx, userId: User['id']) {
  const [locked] = await tx
    .select()
    .from(player)
    .where(eq(player.userId, userId))
    .limit(1)
    .for('update');
  if (locked) {
    return locked;
  }
  const [created] = await tx
    .insert(player)
    .values({ userId })
    .onConflictDoUpdate({ target: player.userId, set: { userId } })
    .returning();
  if (!created) {
    throw new Error('Profile upsert returned no row');
  }
  return created;
}

function assertDetailsAllowed(row: PlayerRow, fields: Partial<PlayerRow>) {
  if (
    fields.dateOfBirth !== undefined &&
    row.dateOfBirth !== null &&
    fields.dateOfBirth !== row.dateOfBirth
  ) {
    throw new DateOfBirthLockedError();
  }
  if ('phone' in fields || 'country' in fields) {
    const phone = 'phone' in fields ? fields.phone : row.phone;
    const country = 'country' in fields ? fields.country : row.country;
    if (phone && country && !phoneMatchesCountryCallingCode(phone, country)) {
      throw new PhoneCountryMismatchError(country);
    }
  }
}

async function assertPolicyAllows(
  { updatePolicy }: ProfileDeps,
  tx: DrizzleTx,
  userId: User['id'],
  updates: Partial<PlayerRow>,
) {
  if (!updatePolicy) {
    return;
  }
  const decision = ProfileUpdateDecisionSchema.parse(
    await updatePolicy.checkUpdate(tx, { userId, changes: Object.freeze({ ...updates }) }),
  );
  if (!decision.allowed) {
    throw new ProfileUpdateRefusedError(decision.reason);
  }
}

async function writeProfile(tx: DrizzleTx, userId: User['id'], updates: Partial<PlayerRow>) {
  const [written] = await tx
    .update(player)
    .set(updates)
    .where(eq(player.userId, userId))
    .returning();
  if (!written) {
    throw new Error('Profile update returned no row');
  }
  return written;
}

export async function updateMyProfile(
  deps: ProfileDeps,
  userId: User['id'],
  data: UpdatePlayerProfileInput,
) {
  const { timezone, username, ...rest } = data;
  const fields = { ...rest, ...(rest.bio ? { bio: moderateBio(rest.bio) } : {}) };
  if (
    fields.dateOfBirth &&
    !isAdultDateOfBirth(fields.dateOfBirth, new Date(), deps.minPlayerAge)
  ) {
    throw new UnderageDateOfBirthError(deps.minPlayerAge);
  }
  await assertUsernameChange(deps, userId, username);

  return deps.drizzle.db.transaction(async (tx) => {
    const row = await lockProfileRow(tx, userId);
    const current = await fetchIdentityByUserId(tx, userId);
    if (!current) {
      throw new ProfileUserNotFoundError(userId);
    }
    const newUsername =
      username !== undefined && !isSameUsername(username, current.username) ? username : null;
    assertDetailsAllowed(row, fields);

    const resolvedTimezone = timezone === undefined ? undefined : resolveTimezone(timezone);
    const updates = pickChanged(row, {
      ...fields,
      ...(resolvedTimezone ? { timezone: resolvedTimezone, timezoneUpdatedAt: new Date() } : {}),
    });
    const changedKeys = Object.keys(updates) as (keyof typeof updates)[];
    if (!changedKeys.length && !newUsername) {
      return toPlayer(row, current.email, current.username);
    }
    if (changedKeys.length) {
      await assertPolicyAllows(deps, tx, userId, updates);
    }
    if (newUsername) {
      await deps.userCommands.setUsername(userId, newUsername, tx);
    }
    const updated = changedKeys.length ? await writeProfile(tx, userId, updates) : row;

    await deps.audit.recordInTransaction(tx, {
      actorId: userId,
      actorType: 'player',
      action: 'player.profile.updated',
      resourceType: 'player',
      resourceId: updated.id,
      before: {
        ...pickFields(row, changedKeys),
        ...(newUsername ? { username: current.username } : {}),
      },
      after: {
        ...pickFields(updated, changedKeys),
        ...(newUsername ? { username: newUsername } : {}),
      },
    });
    return toPlayer(updated, current.email, newUsername ?? current.username);
  });
}
