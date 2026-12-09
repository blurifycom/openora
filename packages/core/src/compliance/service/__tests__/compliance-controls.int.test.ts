import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  AUDIT_WRITER,
  EXCHANGE_RATE_READER,
  IDENTITY_READER,
  LEDGER_PLAY_ELIGIBILITY,
  LOGIN_ENFORCEMENT,
  RG_LIMIT_LEDGER,
  RgLimitExceededError,
  WALLET_COMMANDS,
  PlatformConfigSchema,
  type User,
} from '@openora/core/contracts';
import { auditOutbox } from '@openora/core/server';
import auditPlugin from '@openora/core/audit/plugin';
import exchangeRatePlugin from '@openora/core/fx/plugins/exchange-rate';
import { session, user } from '@openora/core/pam/schema/identity';
import identityPlugin from '@openora/core/pam/plugins/identity';
import walletPlugin from '@openora/core/wallet/plugin';
import {
  createTestDb,
  createTestRedis,
  type TestDb,
  type TestRedis,
} from '../../../testing/real-infra.js';
import { makeRgSpendLedger } from '../../../testing/doubles.js';
import { seedWalletWithBalance } from '../../../testing/seed-wallet.js';
import { ledgerPlayEligibility, ledgerUserLimit } from '@openora/core/wallet/schema';
import { countryRule, rgExclusion, rgFlag, userLimit, type UserLimit } from '../../schema/index.js';
import { ComplianceService, CountryRuleConfirmationRequiredError } from '../compliance.service.js';
import { readExclusionFacts } from '../rg-standing.service.js';
import { RgMonitoringService } from '../rg-monitoring.service.js';
import { CooldownNotElapsedError, RgSelfServiceService } from '../rg-self-service.service.js';
import {
  LimitRaiseNotAllowedError,
  RgService,
  UnpriceableLimitCurrencyError,
} from '../rg.service.js';
import { complianceServices, userEvents } from './compliance-fixture.js';

let testDb: TestDb;
let redis: TestRedis;

beforeAll(async () => {
  testDb = await createTestDb();
  redis = await createTestRedis();
});

afterAll(async () => {
  await Promise.all([testDb?.drop(), redis?.quit()]);
});

function rgServices(
  walletCurrencies: readonly string[] = [],
  spendByPeriodCurrency?: Record<string, string>,
) {
  const { drizzle } = testDb;
  const { events, container } = complianceServices(testDb, redis, [
    identityPlugin,
    auditPlugin,
    exchangeRatePlugin,
    walletPlugin,
  ]);
  const rg = new RgService({
    drizzle,
    events,
    identityReader: container.get(IDENTITY_READER),
    loginEnforcement: container.get(LOGIN_ENFORCEMENT),
    rates: container.get(EXCHANGE_RATE_READER),
    pivotCurrency: 'USD',
    walletCurrencies,
    limitsLedger: container.get(RG_LIMIT_LEDGER),
  });
  const ledger = spendByPeriodCurrency
    ? makeRgSpendLedger(spendByPeriodCurrency)
    : container.get(RG_LIMIT_LEDGER);
  const monitoring = new RgMonitoringService({ drizzle, ledger });
  const selfService = new RgSelfServiceService({
    drizzle,
    events,
    rg,
    monitoring,
    identityReader: container.get(IDENTITY_READER),
    config: PlatformConfigSchema.parse({}).responsibleGambling,
    rates: container.get(EXCHANGE_RATE_READER),
  });
  return {
    rg,
    selfService,
    monitoring,
    eligibility: container.get(LEDGER_PLAY_ELIGIBILITY),
    commands: container.get(WALLET_COMMANDS),
  };
}

it('cooling off revokes all sessions and blocks play until its recorded expiry', async () => {
  const { db } = testDb.drizzle;
  const { rg, eligibility } = rgServices();
  const userId = randomUUID();
  const expiresAt = new Date(Date.now() + 60_000);
  await db
    .insert(user)
    .values({ id: userId, name: 'Cooling off', username: userId, email: `${userId}@example.test` });
  await db.insert(session).values([
    { userId, expiresAt, token: randomUUID() },
    { userId, expiresAt, token: randomUUID() },
  ]);

  const exclusion = await rg.activateCoolingOff(
    userId,
    {
      userId,
      durationHours: 24,
      reason: 'Take a break from play',
    },
    userId,
    'player',
  );
  const [stored] = await db.select().from(rgExclusion).where(eq(rgExclusion.id, exclusion.id));
  if (!stored?.expiresAt) {
    throw new Error('Expected a persisted cooling-off expiry');
  }

  const sessions = await db.select().from(session).where(eq(session.userId, userId));
  expect(sessions).toHaveLength(2);
  for (const activeSession of sessions) {
    expect(activeSession.expiresAt.getTime()).toBeLessThanOrEqual(Date.now());
  }
  expect(await eligibility.isRestricted(userId)).toBe(true);
  expect(await userEvents(db, userId, 'identity.sessions.revoked_all')).toHaveLength(1);
  expect(await userEvents(db, userId, 'rg.cooling_off.activated')).toEqual([
    {
      payload: expect.objectContaining({
        exclusionId: exclusion.id,
        reason: 'Take a break from play',
      }),
    },
  ]);
  const standing = (now: Date) => db.transaction((tx) => readExclusionFacts(tx, userId, now));
  expect((await standing(new Date(stored.expiresAt.getTime() - 1))).activeExclusions).toHaveLength(
    1,
  );
  expect(await standing(stored.expiresAt)).toMatchObject({
    activeExclusions: [],
    lastCoolingOffEndedAt: stored.expiresAt,
  });
});

it('an admin can lower a wager limit but cannot raise it again', async () => {
  const { db } = testDb.drizzle;
  const { rg } = rgServices();
  const userId = randomUUID();
  const actorId = randomUUID();
  const writeLimit = (amount: string) =>
    rg.setPlayerLimit(
      userId,
      {
        userId,
        confirm: true,
        type: 'wager',
        period: 'daily',
        currency: 'USD',
        amount,
        minutes: null,
        reason: 'Review of play limits',
      },
      actorId,
      'admin',
    );

  await writeLimit('10');
  await writeLimit('8');
  await expect(writeLimit('9')).rejects.toBeInstanceOf(LimitRaiseNotAllowedError);
  expect(
    await db
      .select({ amount: ledgerUserLimit.amount })
      .from(ledgerUserLimit)
      .where(eq(ledgerUserLimit.userId, userId)),
  ).toEqual([{ amount: '8.000000000000000000' }]);
  expect(await userEvents(db, userId, 'rg.limit.set')).toHaveLength(2);
});

it('self-exclusion persists, revokes sessions and blocks play', async () => {
  const { db } = testDb.drizzle;
  const { rg, eligibility } = rgServices();
  const userId = randomUUID();
  await db
    .insert(user)
    .values({ id: userId, name: 'Excluded', username: userId, email: `${userId}@example.test` });
  await db
    .insert(session)
    .values({ userId, expiresAt: new Date(Date.now() + 60_000), token: randomUUID() });

  const exclusion = await rg.activateSelfExclusion(
    userId,
    { userId, isPermanent: false, durationMonths: 6, reason: 'Stop playing', confirm: true },
    userId,
    'player',
  );
  const [stored] = await db.select().from(rgExclusion).where(eq(rgExclusion.id, exclusion.id));
  expect(stored).toMatchObject({
    userId,
    kind: 'self_exclusion',
    status: 'active',
    reason: 'Stop playing',
    isPermanent: false,
  });
  expect(stored?.expiresAt).toBeInstanceOf(Date);
  const sessions = await db.select().from(session).where(eq(session.userId, userId));
  expect(sessions).toHaveLength(1);
  expect(sessions[0]?.expiresAt.getTime()).toBeLessThanOrEqual(Date.now());
  expect(await eligibility.isRestricted(userId)).toBe(true);
  expect(await userEvents(db, userId, 'rg.self_exclusion.activated')).toEqual([
    { payload: expect.objectContaining({ exclusionId: exclusion.id, reason: 'Stop playing' }) },
  ]);
});

it('a country blacklist and KYC exemption require confirmation and queue audit records', async () => {
  const { drizzle } = testDb;
  const { db } = drizzle;
  const { events, container } = complianceServices(testDb, redis, [identityPlugin, auditPlugin]);
  const compliance = new ComplianceService(drizzle, events, null, container.get(AUDIT_WRITER));
  const actorId = randomUUID();
  const countryCode = 'NZ';
  const changes = {
    countryCode,
    blacklisted: true,
    redirectIp: false,
    kycRequired: false,
    expectedUpdatedAt: null,
  };

  await expect(compliance.upsertCountryRule(changes, actorId)).rejects.toBeInstanceOf(
    CountryRuleConfirmationRequiredError,
  );
  expect(
    await db.select().from(countryRule).where(eq(countryRule.countryCode, countryCode)),
  ).toEqual([]);
  await compliance.upsertCountryRule({ ...changes, confirm: true }, actorId);

  expect(await compliance.listGloballyBlockedCountries()).toContain(countryCode);
  expect(await compliance.resolveKycRequirement(countryCode)).toEqual({
    required: false,
    reason: 'country_exempt',
  });
  const records = await db
    .select({ entry: auditOutbox.entry })
    .from(auditOutbox)
    .where(sql`${auditOutbox.entry} ->> 'actorId' = ${actorId}`);
  expect(records).toHaveLength(2);
  expect(records.map(({ entry }) => entry)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        resourceId: countryCode,
        action: 'compliance.country_rule.setting_changed',
        after: { setting: 'blacklisted', value: true },
      }),
      expect.objectContaining({
        resourceId: countryCode,
        action: 'compliance.country_rule.setting_changed',
        after: { setting: 'kycRequired', value: false },
      }),
    ]),
  );
});

it('keeps a player limit in force until an increase and removal are confirmed after cooldown', async () => {
  const { db } = testDb.drizzle;
  const { selfService } = rgServices();
  const userId = randomUUID();
  const input = {
    type: 'wager' as const,
    period: 'daily' as const,
    currency: 'USD',
    amount: '10',
    minutes: null,
  };
  const initial = await selfService.upsertLimit(userId, input);
  await selfService.upsertLimit(userId, { ...input, amount: '20' });
  let [stored] = await db.select().from(userLimit).where(eq(userLimit.id, initial.id));
  expect(stored).toMatchObject({
    amount: '10.000000000000000000',
    pendingKind: 'increase',
    pendingAmount: '20.000000000000000000',
  });
  await expect(selfService.confirmPendingChange(initial.id, userId)).rejects.toBeInstanceOf(
    CooldownNotElapsedError,
  );
  await db
    .update(userLimit)
    .set({ pendingEffectiveAt: new Date(Date.now() - 1000) })
    .where(eq(userLimit.id, initial.id));
  await selfService.confirmPendingChange(initial.id, userId);
  [stored] = await db.select().from(userLimit).where(eq(userLimit.id, initial.id));
  expect(stored).toMatchObject({ amount: '20.000000000000000000', pendingKind: null });
  await selfService.requestLimitRemoval(initial.id, userId);
  await expect(selfService.confirmPendingChange(initial.id, userId)).rejects.toBeInstanceOf(
    CooldownNotElapsedError,
  );
  [stored] = await db.select().from(userLimit).where(eq(userLimit.id, initial.id));
  expect(stored).toMatchObject({ amount: '20.000000000000000000', pendingKind: 'removal' });
  await db
    .update(userLimit)
    .set({ pendingEffectiveAt: new Date(Date.now() - 1000) })
    .where(eq(userLimit.id, initial.id));
  expect(await selfService.confirmPendingChange(initial.id, userId)).toBeNull();
  expect(await db.select().from(userLimit).where(eq(userLimit.id, initial.id))).toEqual([]);
  expect(await userEvents(db, userId, 'rg.limit.change_requested')).toHaveLength(2);
  expect(await userEvents(db, userId, 'rg.limit.change_confirmed')).toHaveLength(2);
});

it('keeps refusing stakes at a loss limit until a raise or removal is confirmed after cooldown', async () => {
  const { db } = testDb.drizzle;
  const { selfService, commands } = rgServices();
  const userId = randomUUID();
  await seedWalletWithBalance(testDb, userId, '100');
  await db.insert(ledgerPlayEligibility).values({
    userId,
    rgBlocked: false,
    isActive: true,
    banned: false,
    status: 'active',
    version: 1,
  });
  const stake = (amount: string) =>
    db.transaction((tx) => commands.debit(tx, { userId, amount, currency: 'USD', type: 'bet' }));
  const elapseCooldown = (id: UserLimit['id']) =>
    db
      .update(userLimit)
      .set({ pendingEffectiveAt: new Date(Date.now() - 1000) })
      .where(eq(userLimit.id, id));
  const input = {
    type: 'loss' as const,
    period: 'daily' as const,
    currency: 'USD',
    amount: '10',
    minutes: null,
  };
  const limit = await selfService.upsertLimit(userId, input);
  await stake('10');

  await selfService.upsertLimit(userId, { ...input, amount: '50' });
  await expect(stake('0.01')).rejects.toBeInstanceOf(RgLimitExceededError);
  await elapseCooldown(limit.id);
  await expect(stake('0.01')).rejects.toBeInstanceOf(RgLimitExceededError);
  await selfService.confirmPendingChange(limit.id, userId);
  await stake('40');

  await selfService.requestLimitRemoval(limit.id, userId);
  await expect(stake('0.01')).rejects.toMatchObject({ data: { limitType: 'loss' } });
  await elapseCooldown(limit.id);
  await selfService.confirmPendingChange(limit.id, userId);
  expect(await stake('0.01')).toMatchObject({ ok: true, moved: true });
});

it('accepts a limit in a wallet currency without a rate and refuses any other', async () => {
  const { selfService } = rgServices(['PLN']);
  const setLimit = (currency: string) =>
    selfService.upsertLimit(randomUUID(), {
      type: 'wager',
      period: 'daily',
      currency,
      amount: '10',
      minutes: null,
    });

  expect(await setLimit('PLN')).toMatchObject({ currency: 'PLN' });
  await expect(setLimit('SEK')).rejects.toBeInstanceOf(UnpriceableLimitCurrencyError);
});

it('re-decides the limit threshold flag from the limits left after one of a type is removed', async () => {
  const { db } = testDb.drizzle;
  const { selfService, monitoring } = rgServices([], { 'daily:USD': '90', 'weekly:USD': '90' });
  const removeAfterCooldown = async (limitId: UserLimit['id'], userId: User['id']) => {
    await selfService.requestLimitRemoval(limitId, userId);
    await db
      .update(userLimit)
      .set({ pendingEffectiveAt: new Date(Date.now() - 1000) })
      .where(eq(userLimit.id, limitId));
    await selfService.confirmPendingChange(limitId, userId);
  };
  const activeFlags = (userId: User['id']) =>
    db
      .select()
      .from(rgFlag)
      .where(and(eq(rgFlag.userId, userId), eq(rgFlag.status, 'active')));
  const depositLimit = { type: 'deposit' as const, currency: 'USD', minutes: null };
  const withLimits = async () => {
    const userId = randomUUID();
    const daily = await selfService.upsertLimit(userId, {
      ...depositLimit,
      period: 'daily',
      amount: '100',
    });
    const weekly = await selfService.upsertLimit(userId, {
      ...depositLimit,
      period: 'weekly',
      amount: '1000',
    });
    await monitoring.evaluateUser(userId, 'wallet.deposit.completed');
    return { userId, daily, weekly };
  };

  const keeps = await withLimits();
  await removeAfterCooldown(keeps.weekly.id, keeps.userId);
  const kept = await activeFlags(keeps.userId);
  expect(kept).toHaveLength(1);
  expect(kept[0]?.detail).toMatchObject({ period: 'daily', actual: '90' });
  await removeAfterCooldown(keeps.daily.id, keeps.userId);
  expect(await activeFlags(keeps.userId)).toHaveLength(0);

  const clears = await withLimits();
  expect(await activeFlags(clears.userId)).toHaveLength(1);
  await removeAfterCooldown(clears.daily.id, clears.userId);
  expect(await activeFlags(clears.userId)).toHaveLength(0);
});
