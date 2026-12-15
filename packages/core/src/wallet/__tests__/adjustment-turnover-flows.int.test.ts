import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { DEFAULT_PAYMENT_PROVIDER } from '@openora/core/contracts';
import { auditOutbox, findOneOrThrow, moneyCompare } from '@openora/core/server';
import {
  createTestDb,
  createTestRedis,
  seedUser,
  type TestDb,
  type TestRedis,
} from '@openora/core/testing';
import { promoGrant } from '@openora/core/promo/schema/bonus';
import { exchangeRateQuote } from '@openora/core/fx/schema/exchange-rate';
import { adminRole, adminRoleAssignment, adminRolePermission } from '@openora/core/iam/schema';
import { walletDepositAddress, walletTurnover, walletTurnoverEntry } from '../schema/index.js';
import {
  auditFor,
  balanceOf,
  eventsFor,
  ledgerOf,
  seedWallet,
  seedWalletAdmin,
  walletWorld,
} from '../../testing/wallet-flow-harness.js';

let db: TestDb;
let redis: TestRedis;

beforeAll(async () => {
  db = await createTestDb();
  redis = await createTestRedis();
});

afterAll(async () => {
  await Promise.all([db?.drop(), redis?.quit()]);
});

it('allows only super admins to debit the real balance and audits one competing debit', async () => {
  const [{ userId, playerId, walletId }, superAdminId, viewerId] = await Promise.all([
    seedWallet(db),
    seedWalletAdmin(db, true),
    seedWalletAdmin(db, false),
  ]);
  const world = walletWorld(db, redis, { turnover: true });
  const adjust = world.client(superAdminId).manualAdjustment;
  const request = {
    userId,
    direction: 'debit' as const,
    currency: 'USD',
    amount: '8',
    reason: 'Correct duplicate credit',
    idempotencyKey: randomUUID(),
  };
  await expect(world.client().manualAdjustment(request)).rejects.toMatchObject({
    code: 'UNAUTHORIZED',
  });
  await expect(world.client(viewerId).manualAdjustment(request)).rejects.toMatchObject({
    code: 'FORBIDDEN',
  });
  await expect(adjust({ ...request, reason: ' ' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  await expect(adjust({ ...request, amount: '11' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  expect(await ledgerOf(db, walletId)).toHaveLength(1);
  expect(await auditFor(db, 'wallet.manual_adjustment.created', playerId)).toHaveLength(0);
  const results = await Promise.allSettled([
    adjust(request),
    adjust({ ...request, idempotencyKey: randomUUID() }),
  ]);
  expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
  expect(results.find(({ status }) => status === 'rejected')).toMatchObject({
    reason: { code: 'BAD_REQUEST' },
  });
  const moves = (await ledgerOf(db, walletId)).filter(({ type }) => type !== 'deposit');
  expect(moves).toMatchObject([{ direction: 'debit', status: 'completed' }]);
  expect(moneyCompare(await balanceOf(db, walletId), '2')).toBe(0);
  expect(
    await db.drizzle.db
      .select()
      .from(walletTurnoverEntry)
      .where(eq(walletTurnoverEntry.userId, userId)),
  ).toHaveLength(0);
  expect(await auditFor(db, 'wallet.manual_adjustment.created', playerId)).toMatchObject([
    {
      entry: {
        actorId: superAdminId,
        before: { balance: '10.000000000000000000', currency: 'USD' },
        after: { reason: request.reason, transactionId: moves[0]!.id },
      },
    },
  ]);
  expect(await eventsFor(db, 'wallet.manual_adjustment.created', moves[0]!.id)).toHaveLength(1);
});

it('replays a manual debit once and rejects a changed direction for the same key', async () => {
  const [{ userId, walletId }, adminId] = await Promise.all([
    seedWallet(db),
    seedWalletAdmin(db, true),
  ]);
  const adjust = walletWorld(db, redis).client(adminId).manualAdjustment;
  const request = {
    userId,
    direction: 'debit' as const,
    currency: 'USD',
    amount: '3',
    reason: 'Correct duplicate credit',
    idempotencyKey: randomUUID(),
  };
  const first = await adjust(request);
  expect(await adjust(request)).toEqual(first);
  await expect(adjust({ ...request, direction: 'credit' })).rejects.toMatchObject({
    code: 'CONFLICT',
  });
  expect(moneyCompare(await balanceOf(db, walletId), '7')).toBe(0);
  expect((await ledgerOf(db, walletId)).filter(({ type }) => type === 'manual_debit')).toHaveLength(
    1,
  );
});

it('checks bonus before deposit turnover and reverses a qualifying stake once', async () => {
  const [{ userId, walletId }, viewerId] = await Promise.all([
    seedWallet(db),
    seedWalletAdmin(db, false),
  ]);
  const { commands, service, client } = walletWorld(db, redis, {
    turnover: true,
    blockBonusWithdrawals: true,
  });
  const address = randomUUID();
  await db.drizzle.db.insert(walletDepositAddress).values({
    address,
    userId,
    currency: 'USD',
    providerName: DEFAULT_PAYMENT_PROVIDER,
  });
  const deposit = () =>
    service.creditDepositByAddress({
      kind: 'deposit',
      address,
      amount: '3',
      currency: 'USD',
      externalId: randomUUID(),
      txHash: randomUUID(),
    });
  await Promise.all([deposit(), deposit()]);
  await db.drizzle.db.insert(promoGrant).values({
    userId,
    currency: 'USD',
    source: 'deposit',
    sourceRef: randomUUID(),
    terms: { wageringMultiplier: '2', expiryDays: 30, weights: [] },
    grantedAmount: '3',
    bonusBalance: '3',
    linkedCash: '6',
    wageringRequired: '6',
    expiresAt: new Date(Date.now() + 60_000),
  });
  expect(
    await db.drizzle.db
      .select()
      .from(walletTurnoverEntry)
      .where(eq(walletTurnoverEntry.userId, userId)),
  ).toHaveLength(2);
  const assertProgress = async (expected: string) => {
    const [row] = await db.drizzle.db
      .select()
      .from(walletTurnover)
      .where(eq(walletTurnover.userId, userId));
    expect(moneyCompare(row!.progress, expected)).toBe(0);
  };
  const outflow = (amount = '1') =>
    client(userId).withdraw({ currency: 'USD', amount, idempotencyKey: randomUUID() });
  const summary = await client(viewerId).admin.turnover.get({ userId });
  expect(summary).toMatchObject({ pivotCurrency: 'USD', locked: true });
  expect(moneyCompare(summary.remaining, '6')).toBe(0);
  await expect(
    client(viewerId).admin.turnover.clear({ userId, reason: 'Customer requested release' }),
  ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  const balance = await client(userId).getBalance();
  expect(balance.free).toBe('0');
  expect(moneyCompare(balance.locked!, '16')).toBe(0);
  expect(moneyCompare(balance.bonusLocked!, '6')).toBe(0);
  await expect(outflow('11')).rejects.toMatchObject({
    code: 'CONFLICT',
    data: { reason: 'bonus_funds_locked' },
  });
  await expect(outflow()).rejects.toMatchObject({
    code: 'CONFLICT',
    data: { reason: 'turnover_requirement_unmet' },
  });
  const providerRef = {
    providerName: 'integration',
    providerRefId: randomUUID(),
    externalRoundId: randomUUID(),
  };
  const placed = await db.drizzle.db.transaction((tx) =>
    commands.debit(tx, {
      userId,
      currency: 'USD',
      amount: '6',
      type: 'bet',
      providerRef,
      context: { provider: providerRef.providerName, product: 'casino' },
    }),
  );
  if (!placed.ok || !placed.moved) {
    throw new Error('stake did not move');
  }
  await assertProgress('6');
  const reversalRef = { ...providerRef, providerRefId: randomUUID() };
  const reverse = () =>
    db.drizzle.db.transaction((tx) =>
      commands.credit(tx, {
        userId,
        currency: 'USD',
        amount: '6',
        type: 'bet_reversal',
        providerRef: reversalRef,
        reversesTransactionId: placed.transactionId,
      }),
    );
  const reversals = await Promise.all([reverse(), reverse()]);
  expect(reversals.filter((result) => result.ok && result.moved)).toHaveLength(1);
  await assertProgress('0');
  await expect(outflow()).rejects.toMatchObject({ code: 'CONFLICT' });
  expect(
    (await ledgerOf(db, walletId))
      .filter(({ type }) => type !== 'deposit')
      .map(({ type }) => type)
      .sort(),
  ).toEqual(['bet', 'bet_reversal']);
  expect(moneyCompare(await balanceOf(db, walletId), '16')).toBe(0);
});

it('allows a manual credit and replays it without adding turnover', async () => {
  const [{ userId, playerId, walletId }, adminId] = await Promise.all([
    seedWallet(db),
    seedWalletAdmin(db, true),
  ]);
  const world = walletWorld(db, redis, { turnover: true });
  const request = {
    userId,
    direction: 'credit' as const,
    currency: 'USD',
    amount: '3',
    reason: 'Correct missing credit',
    idempotencyKey: randomUUID(),
  };
  const adjust = world.client(adminId).manualAdjustment;
  const [first, replay] = await Promise.all([adjust(request), adjust(request)]);
  expect(first).toEqual(replay);
  expect(first.status).toBe('completed');
  const otherAdminId = await seedWalletAdmin(db, true);
  for (const changed of [
    { ...request, direction: 'debit' as const },
    { ...request, reason: 'Different adjustment reason' },
    { ...request, amount: '4' },
    { ...request, currency: 'EUR' },
  ]) {
    await expect(adjust(changed)).rejects.toMatchObject({ code: 'CONFLICT' });
  }
  await expect(world.client(otherAdminId).manualAdjustment(request)).rejects.toMatchObject({
    code: 'CONFLICT',
  });
  expect(moneyCompare(await balanceOf(db, walletId), '13')).toBe(0);
  expect((await ledgerOf(db, walletId)).filter(({ type }) => type !== 'deposit')).toMatchObject([
    { id: first.transactionId, direction: 'credit' },
  ]);
  expect(
    await db.drizzle.db
      .select()
      .from(walletTurnoverEntry)
      .where(eq(walletTurnoverEntry.userId, userId)),
  ).toHaveLength(0);
  expect(await auditFor(db, 'wallet.manual_adjustment.created', playerId)).toMatchObject([
    {
      entry: {
        actorId: adminId,
        before: { balance: '10.000000000000000000', currency: 'USD' },
        after: {
          balance: '13.000000000000000000',
          currency: 'USD',
          transactionId: first.transactionId,
        },
      },
    },
  ]);
});

it('serializes a qualifying stake and withdrawal against the same balance', async () => {
  const { userId, walletId } = await seedWallet(db);
  const world = walletWorld(db, redis, { turnover: true });
  const address = randomUUID();
  await db.drizzle.db.insert(walletDepositAddress).values({
    address,
    userId,
    currency: 'USD',
    providerName: DEFAULT_PAYMENT_PROVIDER,
  });
  await world.service.creditDepositByAddress({
    kind: 'deposit',
    address,
    amount: '6',
    currency: 'USD',
    externalId: randomUUID(),
    txHash: randomUUID(),
  });
  const [stake, withdrawal] = await Promise.allSettled([
    db.drizzle.db.transaction((tx) =>
      world.commands.debit(tx, {
        userId,
        currency: 'USD',
        amount: '6',
        type: 'bet',
        providerRef: {
          providerName: 'integration',
          providerRefId: randomUUID(),
          externalRoundId: randomUUID(),
        },
        context: { provider: 'integration', product: 'casino' },
      }),
    ),
    world.client(userId).withdraw({ currency: 'USD', amount: '10', idempotencyKey: randomUUID() }),
  ]);
  expect(stake).toMatchObject({ status: 'fulfilled', value: { ok: true, moved: true } });
  const [progress] = await db.drizzle.db
    .select()
    .from(walletTurnover)
    .where(eq(walletTurnover.userId, userId));
  expect(moneyCompare(progress!.progress, '6')).toBe(0);
  const ledger = await ledgerOf(db, walletId);
  const withdrawals = ledger.filter(({ type }) => type === 'withdrawal');
  expect(ledger.filter(({ type }) => type === 'bet')).toHaveLength(1);
  if (withdrawal.status === 'fulfilled') {
    expect(withdrawals).toMatchObject([{ id: withdrawal.value.transactionId, status: 'pending' }]);
    expect(moneyCompare(await balanceOf(db, walletId), '0')).toBe(0);
  } else {
    expect(withdrawal.reason).toMatchObject({ code: 'CONFLICT' });
    expect(withdrawals).toHaveLength(0);
    expect(moneyCompare(await balanceOf(db, walletId), '10')).toBe(0);
  }
});

type World = ReturnType<typeof walletWorld>;

async function depositUsd(world: World, userId: string, amount: string) {
  const address = randomUUID();
  await db.drizzle.db.insert(walletDepositAddress).values({
    address,
    userId,
    currency: 'USD',
    providerName: DEFAULT_PAYMENT_PROVIDER,
  });
  await world.service.creditDepositByAddress({
    kind: 'deposit',
    address,
    amount,
    currency: 'USD',
    externalId: randomUUID(),
    txHash: randomUUID(),
  });
}

function stake(world: World, userId: string, currency: string, amount: string) {
  return db.drizzle.db.transaction((tx) =>
    world.commands.debit(tx, {
      userId,
      currency,
      amount,
      type: 'bet',
      providerRef: {
        providerName: 'integration',
        providerRefId: randomUUID(),
        externalRoundId: randomUUID(),
      },
      context: { provider: 'integration', product: 'casino' },
    }),
  );
}

async function turnoverRow(userId: string) {
  const [row] = await db.drizzle.db
    .select()
    .from(walletTurnover)
    .where(eq(walletTurnover.userId, userId));
  return row!;
}

async function seedAdminRole(permission?: { resource: string; level: 'read' }) {
  const account = await seedUser(db, { role: 'admin' });
  const role = findOneOrThrow(
    await db.drizzle.db
      .insert(adminRole)
      .values({ name: randomUUID(), isSuperAdmin: false })
      .returning(),
    new Error('admin role seed did not return a row'),
  );
  await db.drizzle.db.insert(adminRoleAssignment).values({ userId: account.id, roleId: role.id });
  if (permission) {
    await db.drizzle.db.insert(adminRolePermission).values({ roleId: role.id, ...permission });
  }
  return account.id;
}

it('counts a stake in another currency at its USD value toward the one deposit requirement', async () => {
  const { userId, walletId } = await seedWallet(db, { USD: '10', BTC: '0.001' });
  const world = walletWorld(db, redis, { turnover: true });
  await db.drizzle.db.insert(exchangeRateQuote).values({
    baseCurrency: 'BTC',
    quoteCurrency: 'USD',
    rate: '40000',
    providerAsOf: new Date(),
  });
  await depositUsd(world, userId, '100');

  const placed = await stake(world, userId, 'BTC', '0.001');

  expect(placed).toMatchObject({ ok: true, moved: true });
  const row = await turnoverRow(userId);
  expect(moneyCompare(row.progress, '40')).toBe(0);
  expect(moneyCompare(row.required, '100')).toBe(0);
  expect(moneyCompare(await balanceOf(db, walletId, 'BTC'), '0')).toBe(0);
});

it('clears a remainder at the dust threshold and keeps a larger remainder blocked', async () => {
  const [below, above, viewerId] = await Promise.all([
    seedWallet(db),
    seedWallet(db),
    seedWalletAdmin(db, false),
  ]);
  const world = walletWorld(db, redis, { turnover: true });
  await Promise.all([
    depositUsd(world, below.userId, '100'),
    depositUsd(world, above.userId, '100'),
  ]);
  await stake(world, below.userId, 'USD', '99.99');
  await stake(world, above.userId, 'USD', '99.98');
  const viewer = world.client(viewerId).admin.turnover;

  expect((await viewer.get({ userId: below.userId })).locked).toBe(false);
  expect(
    await world.client(below.userId).withdraw({
      currency: 'USD',
      amount: '1',
      idempotencyKey: randomUUID(),
    }),
  ).toMatchObject({ transactionId: expect.any(String) });

  const blocked = await viewer.get({ userId: above.userId });
  expect(moneyCompare(blocked.remaining, '0.02')).toBe(0);
  expect(blocked.locked).toBe(true);
  await expect(
    world
      .client(above.userId)
      .withdraw({ currency: 'USD', amount: '1', idempotencyKey: randomUUID() }),
  ).rejects.toMatchObject({ code: 'CONFLICT', data: { reason: 'turnover_requirement_unmet' } });
});

it('clears a remainder under a configured 0.20 dust threshold and keeps a larger one blocked', async () => {
  const [below, above, viewerId] = await Promise.all([
    seedWallet(db),
    seedWallet(db),
    seedWalletAdmin(db, false),
  ]);
  const world = walletWorld(db, redis, {
    turnover: true,
    turnoverConfig: { dustThreshold: '0.20' },
  });
  await Promise.all([
    depositUsd(world, below.userId, '100'),
    depositUsd(world, above.userId, '100'),
  ]);
  await stake(world, below.userId, 'USD', '99.81');
  await stake(world, above.userId, 'USD', '99.79');
  const viewer = world.client(viewerId).admin.turnover;

  const cleared = await viewer.get({ userId: below.userId });
  expect(moneyCompare(cleared.remaining, '0.19')).toBe(0);
  expect(cleared.locked).toBe(false);
  expect(
    await world.client(below.userId).withdraw({
      currency: 'USD',
      amount: '10',
      idempotencyKey: randomUUID(),
    }),
  ).toMatchObject({ transactionId: expect.any(String) });

  const blocked = await viewer.get({ userId: above.userId });
  expect(moneyCompare(blocked.remaining, '0.21')).toBe(0);
  expect(blocked.locked).toBe(true);
  await expect(
    world
      .client(above.userId)
      .withdraw({ currency: 'USD', amount: '10', idempotencyKey: randomUUID() }),
  ).rejects.toMatchObject({ code: 'CONFLICT', data: { reason: 'turnover_requirement_unmet' } });
});

it('counts a swapped-in currency at its USD value when swap_in is a credit type, and never refuses the swap', async () => {
  const { userId, walletId } = await seedWallet(db, { USD: '10', BTC: '0.5' });
  await db.drizzle.db.insert(exchangeRateQuote).values({
    baseCurrency: 'ETH',
    quoteCurrency: 'USD',
    rate: '2500',
    providerAsOf: new Date(),
  });
  const world = walletWorld(db, redis, {
    turnover: true,
    turnoverConfig: { creditTypes: ['deposit', 'swap_in'] },
    swap: {
      execute: async ({ idempotencyKey }) => ({
        externalId: idempotencyKey,
        status: 'completed',
        toAmount: '0.004',
      }),
    },
  });
  await depositUsd(world, userId, '100');
  expect((await turnoverRow(userId)).pendingCount).toBe(0);
  expect(moneyCompare((await turnoverRow(userId)).required, '100')).toBe(0);

  const swapped = await world.swap.swap({
    userId,
    fromCurrency: 'BTC',
    toCurrency: 'ETH',
    fromAmount: '0.1',
    idempotencyKey: randomUUID(),
  });

  expect(swapped).toMatchObject({ status: 'completed', toAmount: '0.004' });
  const entries = (
    await db.drizzle.db
      .select()
      .from(walletTurnoverEntry)
      .where(eq(walletTurnoverEntry.userId, userId))
  ).filter(({ source }) => source === 'swap_in');
  expect(entries).toMatchObject([{ currency: 'ETH', status: 'counted' }]);
  expect(moneyCompare(entries[0]!.amount, '0.004')).toBe(0);
  expect(Number(entries[0]!.required)).toBe(10);
  expect(moneyCompare((await turnoverRow(userId)).required, '110')).toBe(0);
  expect(moneyCompare(await balanceOf(db, walletId, 'BTC'), '0.4')).toBe(0);
  expect(moneyCompare(await balanceOf(db, walletId, 'ETH'), '0.004')).toBe(0);
});

it('once the requirement is met only the bonus lock holds back a withdrawal', async () => {
  const { userId } = await seedWallet(db, { USD: '200' });
  const world = walletWorld(db, redis, { turnover: true, blockBonusWithdrawals: true });
  const client = world.client(userId);
  await depositUsd(world, userId, '100');
  await db.drizzle.db.insert(promoGrant).values({
    userId,
    currency: 'USD',
    source: 'deposit',
    sourceRef: randomUUID(),
    terms: { wageringMultiplier: '10', expiryDays: 30, weights: [] },
    grantedAmount: '100',
    bonusBalance: '100',
    linkedCash: '100',
    wageringRequired: '1000',
    expiresAt: new Date(Date.now() + 60_000),
  });
  const before = await client.getBalance();
  expect(moneyCompare(before.locked!, '300')).toBe(0);
  expect(moneyCompare(before.free!, '0')).toBe(0);
  expect(moneyCompare(before.bonusLocked!, '100')).toBe(0);
  await expect(
    client.withdraw({ currency: 'USD', amount: '10', idempotencyKey: randomUUID() }),
  ).rejects.toMatchObject({ code: 'CONFLICT', data: { reason: 'turnover_requirement_unmet' } });

  expect(await stake(world, userId, 'USD', '100')).toMatchObject({ ok: true, moved: true });

  const met = await client.getBalance();
  expect(moneyCompare(met.free!, '100')).toBe(0);
  expect(moneyCompare(met.locked!, '100')).toBe(0);
  expect(moneyCompare(met.bonusLocked!, '100')).toBe(0);
  expect(
    await client.withdraw({ currency: 'USD', amount: '10', idempotencyKey: randomUUID() }),
  ).toMatchObject({ transactionId: expect.any(String) });
  await expect(
    client.withdraw({ currency: 'USD', amount: '100', idempotencyKey: randomUUID() }),
  ).rejects.toMatchObject({ code: 'CONFLICT', data: { reason: 'bonus_funds_locked' } });
});

it('a sportsbook share change is stored, reset drops the override, and each save is audited', async () => {
  const adminId = await seedWalletAdmin(db, true);
  const admin = walletWorld(db, redis, { turnover: true }).client(adminId).admin.turnoverConfig;

  expect(await admin.get()).toMatchObject({
    productPercent: { sportsbook: 100 },
    overrides: {},
  });
  expect(await admin.update({ productPercent: { sportsbook: 50 } })).toMatchObject({
    productPercent: { sportsbook: 50 },
    overrides: { sportsbook: 50 },
  });
  const restored = await admin.update({ productPercent: { sportsbook: null } });
  expect(restored.productPercent.sportsbook).toBe(100);
  expect(restored.overrides.sportsbook).toBeUndefined();
  await expect(admin.update({ productPercent: { sportsbook: 101 } })).rejects.toMatchObject({
    code: 'BAD_REQUEST',
  });
  await expect(admin.update({ productPercent: { sportsbook: 50.5 } })).rejects.toMatchObject({
    code: 'BAD_REQUEST',
  });

  const saves = await db.drizzle.db
    .select()
    .from(auditOutbox)
    .where(
      sql`${auditOutbox.entry}->>'action' = 'wallet.turnover_config.updated' AND ${auditOutbox.entry}->>'resourceType' = 'wallet_turnover_config'`,
    );
  expect(saves).toHaveLength(2);
  expect(saves.some(({ entry }) => JSON.stringify(entry).includes('"sportsbook":50'))).toBe(true);
});

it('only staff holding turnover-config can read or change the sportsbook share', async () => {
  const [readerId, noRoleId] = await Promise.all([
    seedAdminRole({ resource: 'turnover-config', level: 'read' }),
    seedAdminRole(),
  ]);
  const world = walletWorld(db, redis, { turnover: true });
  const change = { productPercent: { sportsbook: 10 } };

  expect(await world.client(readerId).admin.turnoverConfig.get()).toMatchObject({
    productPercent: { sportsbook: 100 },
  });
  await expect(world.client(readerId).admin.turnoverConfig.update(change)).rejects.toMatchObject({
    code: 'FORBIDDEN',
  });
  await expect(world.client(noRoleId).admin.turnoverConfig.get()).rejects.toMatchObject({
    code: 'FORBIDDEN',
  });
  await expect(world.client(noRoleId).admin.turnoverConfig.update(change)).rejects.toMatchObject({
    code: 'FORBIDDEN',
  });
});
