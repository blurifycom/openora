import {
  DrizzleService,
  assertRateLimit,
  moderateContent,
  makeNotFoundError,
  createDomainError,
  moneyCompare,
} from '@openora/core/server';
import type {
  PlayerProvisioning,
  PlayerRegistrationRecord,
  User,
  WalletReader,
  WalletBalanceReading,
  ExchangeRateReader,
  AuditWritePort,
  UserCommands,
  ProfileUpdatePolicy,
  RateLimiterAdapter,
  RateLimitKey,
} from '@openora/core/contracts';
import {
  ProfileUpdateDecisionSchema,
  RATE_LIMIT_KEYS,
  isAdultDateOfBirth,
  makeRateLimitKey,
  resolveTimezone,
} from '@openora/core/contracts';
import { eq } from 'drizzle-orm';
import { player, playerAcquisition } from '../schema/index.js';
import type {
  UpdatePlayerProfileInput,
  SetDisplayCurrencyInput,
  SetDisplayDecimalPlacesInput,
  DisplayCurrencyInfo,
} from '../contract/index.js';
import { toPlayer, fetchIdentityByUserId } from '../../shared/player-mapper.js';
import { assertUsernameAllowed, isSameUsername } from '../../shared/username.js';
import { phoneMatchesCountryCallingCode } from './phone-country.js';

const ProfileUserNotFoundError = makeNotFoundError('User');

export const UnsupportedDisplayCurrencyError = createDomainError<[currency: string]>(
  'UnsupportedDisplayCurrencyError',
  (currency) => `Display currency not supported: ${currency}`,
);

export const PhoneCountryMismatchError = createDomainError<[country: string]>(
  'PhoneCountryMismatchError',
  (country) => `Phone number does not match the calling code for country ${country}`,
  { reason: 'phone_country_mismatch' },
);

export const BioBlockedError = createDomainError<[]>(
  'BioBlockedError',
  () => 'Bio contains prohibited language',
  { reason: 'prohibited_language', field: 'bio' },
);

export const UnderageDateOfBirthError = createDomainError<[minAge: number]>(
  'UnderageDateOfBirthError',
  (minAge) => `Player must be at least ${minAge} years old`,
  { reason: 'underage', field: 'dateOfBirth' },
);

export const DateOfBirthLockedError = createDomainError<[]>(
  'DateOfBirthLockedError',
  () => 'Date of birth cannot be changed once set',
  { reason: 'date_of_birth_locked', field: 'dateOfBirth' },
);

export class ProfileUpdateRefusedError extends Error {
  readonly data: { reason: string };

  constructor(reason: string) {
    super(`Profile update refused: ${reason}`);
    this.name = 'ProfileUpdateRefusedError';
    this.data = { reason };
  }
}

const VALUE_COMPARISON_CURRENCY = 'USD';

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

export type ProfileServiceDeps = {
  drizzle: DrizzleService;
  walletReader: WalletReader;
  exchangeRateReader: ExchangeRateReader;
  audit: AuditWritePort;
  userCommands: UserCommands;
  limiter: RateLimiterAdapter<RateLimitKey>;
  supportedDisplayCurrencies: readonly string[];
  minPlayerAge: number;
  reservedUsernames?: readonly string[];
  updatePolicy?: ProfileUpdatePolicy | null;
};

export class ProfileService implements PlayerProvisioning {
  private readonly drizzle: DrizzleService;
  private readonly walletReader: WalletReader;
  private readonly exchangeRateReader: ExchangeRateReader;
  private readonly audit: AuditWritePort;
  private readonly userCommands: UserCommands;
  private readonly limiter: RateLimiterAdapter<RateLimitKey>;
  private readonly supportedDisplayCurrencies: readonly string[];
  private readonly minPlayerAge: number;
  private readonly reservedUsernames?: readonly string[];
  private readonly updatePolicy: ProfileUpdatePolicy | null;

  constructor({
    drizzle,
    walletReader,
    exchangeRateReader,
    audit,
    userCommands,
    limiter,
    supportedDisplayCurrencies,
    minPlayerAge,
    reservedUsernames,
    updatePolicy = null,
  }: ProfileServiceDeps) {
    this.drizzle = drizzle;
    this.walletReader = walletReader;
    this.exchangeRateReader = exchangeRateReader;
    this.audit = audit;
    this.userCommands = userCommands;
    this.limiter = limiter;
    this.supportedDisplayCurrencies = supportedDisplayCurrencies;
    this.minPlayerAge = minPlayerAge;
    this.reservedUsernames = reservedUsernames;
    this.updatePolicy = updatePolicy;
  }

  async createForRegistration(
    { userId, acquisition, ...consent }: PlayerRegistrationRecord,
    onCreated?: (tx: unknown, playerId: string) => Promise<void>,
  ) {
    return this.drizzle.db.transaction(async (tx) => {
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
        await this.audit.recordInTransaction(tx, {
          actorId: userId,
          actorType: 'player',
          action: 'player.acquisition.recorded',
          resourceType: 'player',
          resourceId: inserted.id,
          after: {
            paramKeys: Object.keys(acquisition.params).sort(),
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

  private async ensureProfileRow(userId: User['id']) {
    const identity = await fetchIdentityByUserId(this.drizzle.db, userId);
    if (!identity) {
      throw new ProfileUserNotFoundError(userId);
    }

    const [existing] = await this.drizzle.db.select().from(player).where(eq(player.userId, userId));
    if (existing) {
      return { row: existing, identity };
    }

    const [created] = await this.drizzle.db
      .insert(player)
      .values({ userId })
      .onConflictDoUpdate({ target: player.userId, set: { userId } })
      .returning();
    return { row: created, identity };
  }

  private async ensureProfile(userId: User['id']) {
    const { row, identity } = await this.ensureProfileRow(userId);
    return toPlayer(row, identity.email, identity.username);
  }

  async getMyProfile(userId: User['id']) {
    return this.ensureProfile(userId);
  }

  async recordTimezone(userId: User['id'], timezone: string): Promise<void> {
    const resolved = resolveTimezone(timezone);
    if (!resolved) {
      return;
    }
    await this.drizzle.db
      .update(player)
      .set({ timezone: resolved, timezoneUpdatedAt: new Date() })
      .where(eq(player.userId, userId));
  }

  async updateMyProfile(userId: User['id'], data: UpdatePlayerProfileInput) {
    const { timezone, username, ...rest } = data;
    const fields = { ...rest, ...(rest.bio ? { bio: moderateBio(rest.bio) } : {}) };
    if (
      fields.dateOfBirth &&
      !isAdultDateOfBirth(fields.dateOfBirth, new Date(), this.minPlayerAge)
    ) {
      throw new UnderageDateOfBirthError(this.minPlayerAge);
    }
    const identity = await fetchIdentityByUserId(this.drizzle.db, userId);
    if (!identity) {
      throw new ProfileUserNotFoundError(userId);
    }
    if (username !== undefined && !isSameUsername(username, identity.username)) {
      assertUsernameAllowed(username, this.reservedUsernames);
      await assertRateLimit(
        this.limiter,
        makeRateLimitKey(RATE_LIMIT_KEYS.USERNAME_CHANGE, userId),
        USERNAME_CHANGE_RATE_LIMIT,
      );
    }

    return this.drizzle.db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(player)
        .where(eq(player.userId, userId))
        .limit(1)
        .for('update');
      let row = locked;
      if (!row) {
        const [created] = await tx
          .insert(player)
          .values({ userId })
          .onConflictDoUpdate({ target: player.userId, set: { userId } })
          .returning();
        if (!created) {
          throw new Error('Profile upsert returned no row');
        }
        row = created;
      }
      const current = await fetchIdentityByUserId(tx, userId);
      if (!current) {
        throw new ProfileUserNotFoundError(userId);
      }
      const newUsername =
        username !== undefined && !isSameUsername(username, current.username) ? username : null;

      if (
        fields.dateOfBirth !== undefined &&
        row.dateOfBirth !== null &&
        fields.dateOfBirth !== row.dateOfBirth
      ) {
        throw new DateOfBirthLockedError();
      }

      if ('phone' in fields || 'country' in fields) {
        const effectivePhone = 'phone' in fields ? fields.phone : row.phone;
        const effectiveCountry = 'country' in fields ? fields.country : row.country;
        if (
          effectivePhone &&
          effectiveCountry &&
          !phoneMatchesCountryCallingCode(effectivePhone, effectiveCountry)
        ) {
          throw new PhoneCountryMismatchError(effectiveCountry);
        }
      }

      const resolvedTimezone = timezone === undefined ? undefined : resolveTimezone(timezone);
      const candidate = {
        ...fields,
        ...(resolvedTimezone ? { timezone: resolvedTimezone, timezoneUpdatedAt: new Date() } : {}),
      };
      const updates = pickChanged(row, candidate);
      const changedKeys = Object.keys(updates) as (keyof typeof updates)[];
      if (!changedKeys.length && !newUsername) {
        return toPlayer(row, current.email, current.username);
      }

      if (changedKeys.length && this.updatePolicy) {
        const decision = ProfileUpdateDecisionSchema.parse(
          await this.updatePolicy.checkUpdate(tx, {
            userId,
            changes: Object.freeze({ ...updates }),
          }),
        );
        if (!decision.allowed) {
          throw new ProfileUpdateRefusedError(decision.reason);
        }
      }

      if (newUsername) {
        await this.userCommands.setUsername(userId, newUsername, tx);
      }

      let updated = row;
      if (changedKeys.length) {
        const [written] = await tx
          .update(player)
          .set(updates)
          .where(eq(player.userId, userId))
          .returning();
        if (!written) {
          throw new Error('Profile update returned no row');
        }
        updated = written;
      }

      await this.audit.recordInTransaction(tx, {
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

  async getMyDisplayCurrency(userId: User['id']): Promise<DisplayCurrencyInfo> {
    const { row } = await this.ensureProfileRow(userId);
    return {
      currency: await this.resolveEffectiveDisplayCurrency(userId, row),
      supported: [...this.supportedDisplayCurrencies],
      decimalPlaces: row.displayDecimalPlaces,
    };
  }

  async setMyDisplayCurrency(
    userId: User['id'],
    input: SetDisplayCurrencyInput,
  ): Promise<DisplayCurrencyInfo> {
    if (!this.supportedDisplayCurrencies.includes(input.currency)) {
      throw new UnsupportedDisplayCurrencyError(input.currency);
    }

    const { row } = await this.ensureProfileRow(userId);
    const before = row.displayCurrency;

    await this.drizzle.db.transaction(async (tx) => {
      await tx
        .update(player)
        .set({ displayCurrency: input.currency })
        .where(eq(player.userId, userId));

      await this.audit.recordInTransaction(tx, {
        actorId: userId,
        actorType: 'player',
        action: 'player.display_currency.set',
        resourceType: 'player',
        resourceId: row.id,
        before: { displayCurrency: before },
        after: { displayCurrency: input.currency },
      });
    });

    return {
      currency: input.currency,
      supported: [...this.supportedDisplayCurrencies],
      decimalPlaces: row.displayDecimalPlaces,
    };
  }

  async setMyDisplayDecimalPlaces(
    userId: User['id'],
    input: SetDisplayDecimalPlacesInput,
  ): Promise<DisplayCurrencyInfo> {
    await this.ensureProfileRow(userId);

    const row = await this.drizzle.db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(player)
        .where(eq(player.userId, userId))
        .limit(1)
        .for('update');
      if (!locked) {
        throw new ProfileUserNotFoundError(userId);
      }

      await tx
        .update(player)
        .set({ displayDecimalPlaces: input.decimalPlaces })
        .where(eq(player.id, locked.id));

      await this.audit.recordInTransaction(tx, {
        actorId: userId,
        actorType: 'player',
        action: 'player.display_decimal_places.set',
        resourceType: 'player',
        resourceId: locked.id,
        before: { displayDecimalPlaces: locked.displayDecimalPlaces },
        after: { displayDecimalPlaces: input.decimalPlaces },
      });
      return { ...locked, displayDecimalPlaces: input.decimalPlaces };
    });

    return {
      currency: await this.resolveEffectiveDisplayCurrency(userId, row),
      supported: [...this.supportedDisplayCurrencies],
      decimalPlaces: row.displayDecimalPlaces,
    };
  }

  private async resolveEffectiveDisplayCurrency(
    userId: User['id'],
    row: { displayCurrency: string | null },
  ): Promise<string> {
    if (row.displayCurrency && this.supportedDisplayCurrencies.includes(row.displayCurrency)) {
      return row.displayCurrency;
    }

    const { activeCurrency, balances } = await this.walletReader.getBalances(userId);
    const mostValuable = await this.mostValuableCurrency(balances);
    return mostValuable ?? activeCurrency;
  }

  private async mostValuableCurrency(balances: WalletBalanceReading[]): Promise<string | null> {
    let best: { currency: string; value: string } | null = null;
    for (const balance of balances) {
      if (moneyCompare(balance.balance, '0') <= 0) {
        continue;
      }
      const converted = await this.exchangeRateReader.convert(
        balance.balance,
        balance.currency,
        VALUE_COMPARISON_CURRENCY,
      );
      if (converted === null) {
        continue;
      }
      if (!best || moneyCompare(converted, best.value) > 0) {
        best = { currency: balance.currency, value: converted };
      }
    }
    return best?.currency ?? null;
  }
}
