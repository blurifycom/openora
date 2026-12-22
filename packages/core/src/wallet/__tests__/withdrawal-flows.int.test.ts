import { autoApproveScreenedWithdrawal } from '../service/auto-approval/auto-approve-screened-withdrawal.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { type PaymentAdapter, DEFAULT_PAYMENT_PROVIDER } from '@openora/core/contracts';
import { moneyCompare } from '@openora/core/server';
import { createTestDb, createTestRedis, type TestDb, type TestRedis } from '@openora/core/testing';
import { user } from '@openora/core/pam/schema/identity';
import { playerTag, tag } from '@openora/core/pam/schema/tag';
import { exchangeRateQuote } from '@openora/core/fx/schema/exchange-rate';
import {
  autoWithdrawalRule,
  walletAutoWithdrawalConfig,
  walletTransaction,
  walletWithdrawalAddress,
  walletWithdrawalHold,
} from '../schema/index.js';
import {
  auditFor,
  balanceOf,
  eventsFor,
  ledgerOf,
  seedWithdrawalPin,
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

const request = (amount = '8') => ({ amount, currency: 'USD', idempotencyKey: randomUUID() });

describe('withdrawals', () => {
  it('reserves funds once, replays the same request and refunds only one rejection', async () => {
    const [{ userId, walletId }, adminId] = await Promise.all([
      seedWallet(db),
      seedWalletAdmin(db, true),
    ]);
    const world = walletWorld(db, redis);
    const player = world.client(userId);
    const inputs = [request(), request()];
    const results = await Promise.allSettled(inputs.map((input) => player.withdraw(input)));
    const winner = results.findIndex(({ status }) => status === 'fulfilled');
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(results.find(({ status }) => status === 'rejected')).toMatchObject({
      reason: { code: 'BAD_REQUEST' },
    });
    const created = await player.withdraw(inputs[winner]!);
    expect(results[winner]).toEqual({ status: 'fulfilled', value: created });
    expect(moneyCompare(await balanceOf(db, walletId), '2')).toBe(0);
    expect(
      (await ledgerOf(db, walletId)).filter(({ type }) => type === 'withdrawal'),
    ).toMatchObject([{ id: created.transactionId, status: created.status }]);
    expect(await eventsFor(db, 'wallet.withdrawal.requested', created.transactionId)).toHaveLength(
      1,
    );

    const admin = world.client(adminId);
    const reject = () =>
      admin.withdrawals.reject({
        withdrawalId: created.transactionId,
        reason: 'Operator declined payout',
      });
    const rejected = await Promise.allSettled([reject(), reject()]);
    expect(rejected.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(rejected.find(({ status }) => status === 'rejected')).toMatchObject({
      reason: { code: 'CONFLICT' },
    });
    expect(moneyCompare(await balanceOf(db, walletId), '10')).toBe(0);
    expect(
      (await ledgerOf(db, walletId)).find(({ id }) => id === created.transactionId),
    ).toMatchObject({ status: 'rejected' });
    expect(await eventsFor(db, 'wallet.withdrawal.rejected', created.transactionId)).toHaveLength(
      1,
    );
  });

  it('refunds a provider-confirmed failure after the debit', async () => {
    const [{ userId, playerId, walletId }, adminId] = await Promise.all([
      seedWallet(db),
      seedWalletAdmin(db, true),
    ]);
    const world = walletWorld(db, redis, {
      payment: { processWithdrawal: async () => ({ externalId: randomUUID(), status: 'failed' }) },
    });
    const { transactionId } = await world.client(userId).withdraw(request());
    expect(moneyCompare(await balanceOf(db, walletId), '2')).toBe(0);
    await expect(
      world.client(adminId).withdrawals.approve({ withdrawalId: transactionId }),
    ).resolves.toEqual({ transactionId, status: 'failed' });
    expect((await ledgerOf(db, walletId)).find(({ id }) => id === transactionId)).toMatchObject({
      status: 'failed',
    });
    expect(moneyCompare(await balanceOf(db, walletId), '10')).toBe(0);
    expect(await eventsFor(db, 'wallet.withdrawal.failed', transactionId)).toHaveLength(1);
    expect(await auditFor(db, 'wallet.withdrawal.failed', playerId)).toHaveLength(1);
  });

  it('blocks new requests and an existing approval after a withdrawal lock is applied', async () => {
    const [{ userId, playerId, walletId }, adminId] = await Promise.all([
      seedWallet(db),
      seedWalletAdmin(db, true),
    ]);
    const world = walletWorld(db, redis);
    const { transactionId, status } = await world.client(userId).withdraw(request());
    await db.drizzle.db.insert(tag).values({ key: 'withdrawal_lock' }).onConflictDoNothing();
    const [lock] = await db.drizzle.db.select().from(tag).where(eq(tag.key, 'withdrawal_lock'));
    await db.drizzle.db.insert(playerTag).values({
      tagId: lock!.id,
      playerId,
      assignReason: 'Review pending',
      assignActor: 'manual',
      assignActorUserId: adminId,
    });
    await expect(world.client(userId).withdraw(request('1'))).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    await expect(
      world.client(adminId).withdrawals.approve({ withdrawalId: transactionId }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(
      (await ledgerOf(db, walletId)).filter(({ type }) => type === 'withdrawal'),
    ).toMatchObject([{ id: transactionId, status, providerRefId: null }]);
    expect(moneyCompare(await balanceOf(db, walletId), '2')).toBe(0);
  });

  it('blocks new withdrawals and approval while an account has a hold', async () => {
    const [{ userId, walletId }, adminId] = await Promise.all([
      seedWallet(db),
      seedWalletAdmin(db, true),
    ]);
    const world = walletWorld(db, redis);
    const { transactionId, status } = await world.client(userId).withdraw(request());
    await db.drizzle.db.insert(walletWithdrawalHold).values({
      userId,
      source: 'test',
      reason: 'Outstanding balance',
    });
    await expect(world.client(userId).withdraw(request('1'))).rejects.toMatchObject({
      code: 'CONFLICT',
      data: { reason: 'withdrawal_held' },
    });
    await expect(
      world.client(adminId).withdrawals.approve({ withdrawalId: transactionId }),
    ).rejects.toMatchObject({ code: 'CONFLICT', data: { reason: 'withdrawal_held' } });
    expect(
      (await ledgerOf(db, walletId)).filter(({ type }) => type === 'withdrawal'),
    ).toMatchObject([{ id: transactionId, status, providerRefId: null }]);
    expect(moneyCompare(await balanceOf(db, walletId), '2')).toBe(0);
  });

  it('restores the queued withdrawal when a lock lands with the processing flip', async () => {
    const [{ userId, playerId, walletId }, adminId] = await Promise.all([
      seedWallet(db),
      seedWalletAdmin(db, true),
    ]);
    const processWithdrawal = vi.fn<PaymentAdapter['processWithdrawal']>();
    const world = walletWorld(db, redis, { payment: { processWithdrawal } });
    const { transactionId, status } = await world.client(userId).withdraw(request());
    await db.drizzle.db.insert(tag).values({ key: 'withdrawal_lock' }).onConflictDoNothing();
    await db.drizzle.db.execute(sql`
      create function lock_withdrawal_on_flip() returns trigger language plpgsql as $$
      begin
        insert into player_tag (
          player_id, tag_id, assign_reason, assign_actor, assign_actor_user_id, updated_at
        )
        select player.id, tag.id, 'Review pending', 'manual', new.reviewed_by, now()
        from tag cross join wallet join player on player.user_id = wallet.user_id
        where tag.key = 'withdrawal_lock' and wallet.id = new.wallet_id;
        return null;
      end;
      $$;
      create constraint trigger lock_withdrawal_on_flip
      after update on wallet_transaction deferrable initially deferred
      for each row when (old.status <> 'processing' and new.status = 'processing'
        and new.type = 'withdrawal')
      execute function lock_withdrawal_on_flip();
    `);
    onTestFinished(async () => {
      await db.drizzle.db.execute(sql`
        drop trigger lock_withdrawal_on_flip on wallet_transaction;
        drop function lock_withdrawal_on_flip();
      `);
    });

    await expect(
      world.client(adminId).withdrawals.approve({ withdrawalId: transactionId }),
    ).rejects.toMatchObject({ code: 'CONFLICT', data: { reason: 'withdrawal_locked' } });
    expect(processWithdrawal).not.toHaveBeenCalled();
    expect(
      (await ledgerOf(db, walletId)).filter(({ type }) => type === 'withdrawal'),
    ).toMatchObject([
      {
        id: transactionId,
        status,
        providerName: null,
        providerRefId: null,
        reviewedBy: null,
        reviewedAt: null,
      },
    ]);
    expect(moneyCompare(await balanceOf(db, walletId), '2')).toBe(0);
    expect(await eventsFor(db, 'wallet.withdrawal.approved', transactionId)).toHaveLength(1);
    expect(await eventsFor(db, 'wallet.withdrawal.requeued', transactionId)).toMatchObject([
      { payload: { reason: 'withdrawal_lock' } },
    ]);
    expect(await auditFor(db, 'wallet.withdrawal.requeued', playerId)).toMatchObject([
      { entry: { before: { status: 'processing' }, after: { status, reason: 'withdrawal_lock' } } },
    ]);
  });

  it('locks withdrawals for thirty minutes after five wrong PINs', async () => {
    const { userId, walletId } = await seedWallet(db);
    await seedWithdrawalPin(db, userId, '1234');
    const player = walletWorld(db, redis).client(userId);
    const startedAt = Date.now();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(player.withdraw({ ...request(), withdrawalPin: '4321' })).rejects.toMatchObject({
        code: 'CONFLICT',
      });
    }
    await expect(player.withdraw({ ...request(), withdrawalPin: '1234' })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    const [account] = await db.drizzle.db.select().from(user).where(eq(user.id, userId));
    expect(account!.withdrawalPinLockedUntil!.getTime()).toBeGreaterThanOrEqual(
      startedAt + 30 * 60_000,
    );
    expect(account!.withdrawalPinLockedUntil!.getTime()).toBeLessThanOrEqual(
      Date.now() + 30 * 60_000,
    );
    expect(await ledgerOf(db, walletId)).toHaveLength(1);
    expect(moneyCompare(await balanceOf(db, walletId), '10')).toBe(0);
  });

  it('refuses a saved address still in its first twenty-four hours', async () => {
    const { userId, walletId } = await seedWallet(db, { BTC: '10' });
    const address = randomUUID();
    await db.drizzle.db.insert(walletWithdrawalAddress).values({
      userId,
      currency: 'BTC',
      address,
      label: 'Recently added',
      network: 'ANY',
      createdAt: new Date(Date.now() - (24 * 60 - 1) * 60_000),
    });
    const world = walletWorld(db, redis);
    await expect(
      world.client(userId).withdraw({ ...request(), currency: 'BTC', destinationAddress: address }),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      data: { reason: 'withdrawal_address_cooling_down' },
    });
    expect(await ledgerOf(db, walletId)).toHaveLength(1);
    expect(moneyCompare(await balanceOf(db, walletId, 'BTC'), '10')).toBe(0);
  });
});

it('routes screened withdrawals by their USD value and leaves review-required requests pending', async () => {
  const [under, over, review] = await Promise.all(
    Array.from({ length: 3 }, () => seedWallet(db, { EUR: '100' })),
  );
  await Promise.all([
    db.drizzle.db.insert(exchangeRateQuote).values({
      baseCurrency: 'EUR',
      quoteCurrency: 'USD',
      rate: '0.3',
      providerAsOf: new Date(),
    }),
    db.drizzle.db
      .insert(walletAutoWithdrawalConfig)
      .values({
        fiatThreshold: '20',
        cryptoThreshold: '20',
      })
      .onConflictDoUpdate({
        target: walletAutoWithdrawalConfig.singletonKey,
        set: { fiatThreshold: '20', cryptoThreshold: '20' },
      }),
  ]);
  const world = walletWorld(db, redis, { autoWithdrawal: true });
  const screened = async (account: typeof under, amount: string, reviewRequired: boolean) => {
    const queued = await world
      .client(account.userId)
      .withdraw({ ...request(amount), currency: 'EUR' });
    expect(queued.status).toBe('pending');
    await autoApproveScreenedWithdrawal(world.service, {
      userId: account.userId,
      transactionId: queued.transactionId,
      reviewRequired,
      screenerReviewRequired: false,
    });
    return (await ledgerOf(db, account.walletId)).find(({ id }) => id === queued.transactionId);
  };
  const [approved, tooLarge, reviewRequired] = await Promise.all([
    screened(under!, '50', false),
    screened(over!, '80', false),
    screened(review!, '50', true),
  ]);
  expect(approved).toMatchObject({ status: 'completed' });
  expect(moneyCompare(approved!.autoApprovalPivotAmount!, '15')).toBe(0);
  expect(tooLarge).toMatchObject({ status: 'pending', providerRefId: null });
  expect(reviewRequired).toMatchObject({ status: 'pending', providerRefId: null });
  expect(await auditFor(db, 'wallet.withdrawal.auto_approved', under!.playerId)).toHaveLength(1);
  expect(await auditFor(db, 'wallet.withdrawal.auto_approved', over!.playerId)).toHaveLength(0);
  expect(await auditFor(db, 'wallet.withdrawal.auto_approved', review!.playerId)).toHaveLength(0);
});

it('never puts a withdrawal already sent to the provider back in the queue when its auto-approval cannot be audited', async () => {
  const { userId, walletId } = await seedWallet(db);
  await db.drizzle.db
    .insert(walletAutoWithdrawalConfig)
    .values({ fiatThreshold: '20', cryptoThreshold: '20' })
    .onConflictDoUpdate({
      target: walletAutoWithdrawalConfig.singletonKey,
      set: { fiatThreshold: '20', cryptoThreshold: '20' },
    });
  const refuse = async () => {
    throw new Error('audit unavailable');
  };
  const processWithdrawal = vi.fn<PaymentAdapter['processWithdrawal']>();
  const world = walletWorld(db, redis, {
    autoWithdrawal: true,
    payment: { processWithdrawal },
    audit: {
      record: async () => {
        await db.drizzle.db
          .update(walletTransaction)
          .set({ providerName: DEFAULT_PAYMENT_PROVIDER, providerRefId: randomUUID() })
          .where(
            and(
              eq(walletTransaction.walletId, walletId),
              eq(walletTransaction.status, 'processing'),
            ),
          );
        return refuse();
      },
      recordInTransaction: refuse,
    },
  });
  const { transactionId } = await world.client(userId).withdraw(request());

  await autoApproveScreenedWithdrawal(world.service, {
    userId,
    transactionId,
    reviewRequired: false,
    screenerReviewRequired: false,
  });

  expect((await ledgerOf(db, walletId)).find(({ id }) => id === transactionId)).toMatchObject({
    status: 'pending',
    providerName: null,
    providerRefId: null,
    reviewedAt: null,
    reviewReason: null,
    autoApprovalPivotAmount: null,
  });
  expect(processWithdrawal).not.toHaveBeenCalled();
});

describe('auto-withdrawal rules', () => {
  const ruleOf = (userId: string) =>
    db.drizzle.db.select().from(autoWithdrawalRule).where(eq(autoWithdrawalRule.userId, userId));
  const refusesAudit = () => {
    const refuse = async () => {
      throw new Error('audit unavailable');
    };
    return walletWorld(db, redis, { audit: { record: refuse, recordInTransaction: refuse } });
  };

  it('keeps a change only together with its audit row', async () => {
    const [{ userId }, adminId] = await Promise.all([seedWallet(db), seedWalletAdmin(db, true)]);
    const rules = walletWorld(db, redis).client(adminId).autoWithdrawalRules;
    const unaudited = refusesAudit().client(adminId).autoWithdrawalRules;

    await expect(
      unaudited.set({ userId, threshold: '50', reason: 'Trusted player' }),
    ).rejects.toThrow();
    expect(await ruleOf(userId)).toEqual([]);

    await rules.set({ userId, threshold: '50', reason: 'Trusted player' });
    await rules.set({ userId, threshold: '70', reason: 'Raised' });
    await expect(unaudited.delete({ userId })).rejects.toThrow();
    expect(await ruleOf(userId)).toMatchObject([{ reason: 'Raised' }]);

    expect(await rules.delete({ userId })).toBe(true);
    expect(await rules.delete({ userId })).toBe(false);
    expect(await ruleOf(userId)).toEqual([]);
  });

  it('audits what a change replaced and who made it', async () => {
    const [{ userId }, adminId] = await Promise.all([seedWallet(db), seedWalletAdmin(db, true)]);
    const rules = walletWorld(db, redis).client(adminId).autoWithdrawalRules;

    await rules.set({ userId, threshold: '50', reason: 'Trusted player' });
    await rules.set({ userId, threshold: '70', reason: 'Raised' });
    await rules.delete({ userId });

    const set = await auditFor(db, 'wallet.auto_withdrawal_rule.set', userId);
    const deleted = await auditFor(db, 'wallet.auto_withdrawal_rule.deleted', userId);
    const replaced = (threshold: string, reason: string) => ({
      threshold: expect.stringMatching(new RegExp(`^${threshold}(\\.0+)?$`)),
      reason,
    });
    const auditRow = (change: { before: unknown; after: unknown }) =>
      expect.objectContaining({ entry: expect.objectContaining({ actorId: adminId, ...change }) });
    expect(set).toHaveLength(2);
    expect(set).toEqual(
      expect.arrayContaining([
        auditRow({ before: null, after: replaced('50', 'Trusted player') }),
        auditRow({
          before: replaced('50', 'Trusted player'),
          after: replaced('70', 'Raised'),
        }),
      ]),
    );
    expect(deleted).toMatchObject([
      { entry: { actorId: adminId, before: { reason: 'Raised' }, after: null } },
    ]);
  });
});
