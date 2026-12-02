import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { DRIZZLE, eventOutbox, loadExtensions } from '@openora/core/server';
import { auditLog } from '@openora/core/audit/schema';
import { user } from '@openora/core/pam/schema/identity';
import {
  wallet,
  walletBalance,
  walletReconciliationFinding,
  walletTransaction,
} from '@openora/core/wallet/schema';
import { MONEY_AMOUNT_TOO_LARGE_MESSAGE } from '@openora/core/contracts';
import { TEST_UNPRICED_CURRENCY } from '../test-exchange-rate-provider-plugin.js';
import { TEST_MANUAL_ADJUSTMENT_THRESHOLD as THRESHOLD } from '../test-manual-adjustment-approval-plugin.js';
import {
  asAdmin,
  assignIamRoleByKey,
  bootE2e,
  closeE2e,
  flushAudit,
  registerAndMaterializePlayer,
  uniqueUsername,
  type E2e,
  type TestClient,
} from '../index.js';

const SECOND_ADMIN_PASSWORD = 'password1234';

type Booted = { e2e: E2e; first: TestClient; second: TestClient; firstId: string };

async function bootWithThreshold(withThreshold: boolean): Promise<Booted> {
  const e2e = await bootE2e({
    plugins: [
      ...(await loadExtensions()),
      {
        id: 'testing-exchange-rate-provider',
        path: fileURLToPath(new URL('../test-exchange-rate-provider-plugin.ts', import.meta.url)),
      },
      ...(withThreshold
        ? [
            {
              id: 'testing-manual-adjustment-approval',
              path: fileURLToPath(
                new URL('../test-manual-adjustment-approval-plugin.ts', import.meta.url),
              ),
            },
          ]
        : []),
    ],
  });
  try {
    const first = await asAdmin(e2e.app.app);
    const secondEmail = `${uniqueUsername('second-admin')}@example.test`;
    const secondAccount = await registerAndMaterializePlayer(e2e.app, {
      email: secondEmail,
      password: SECOND_ADMIN_PASSWORD,
    });
    await assignIamRoleByKey(e2e.app.container, secondAccount.userId, 'super-admin');
    const second = await asAdmin(e2e.app.app, {
      email: secondEmail,
      password: SECOND_ADMIN_PASSWORD,
    });
    const [admin] = await e2e.app.container
      .get(DRIZZLE)
      .db.select({ id: user.id })
      .from(user)
      .where(eq(user.email, 'admin@oss.dev'));
    return { e2e, first, second, firstId: admin!.id };
  } catch (err) {
    await closeE2e(e2e);
    throw err;
  }
}

const dbOf = ({ e2e }: Booted) => e2e.app.container.get(DRIZZLE).db;

async function newPlayer({ e2e }: Booted) {
  return registerAndMaterializePlayer(e2e.app, {
    email: `${uniqueUsername('adjusted')}@example.test`,
  });
}

type Player = Awaited<ReturnType<typeof newPlayer>>;

type Adjustment = {
  direction?: 'credit' | 'debit';
  amount: string;
  currency?: string;
  reason?: string;
  idempotencyKey?: string;
};

const adjust = (admin: TestClient, player: Player, input: Adjustment) =>
  admin.post('/wallet/manual-adjustments', {
    userId: player.userId,
    direction: input.direction ?? 'credit',
    amount: input.amount,
    currency: input.currency ?? 'USD',
    reason: input.reason ?? 'support correction',
    idempotencyKey: input.idempotencyKey ?? randomUUID(),
  });

async function balanceOf(booted: Booted, player: Player, currency = 'USD'): Promise<string> {
  const [row] = await dbOf(booted)
    .select({ amount: walletBalance.amount })
    .from(walletBalance)
    .innerJoin(wallet, eq(wallet.id, walletBalance.walletId))
    .where(and(eq(wallet.userId, player.userId), eq(walletBalance.currency, currency)));
  return Number(row?.amount ?? '0').toString();
}

async function rowOf(booted: Booted, transactionId: string) {
  const [row] = await dbOf(booted)
    .select()
    .from(walletTransaction)
    .where(eq(walletTransaction.id, transactionId));
  return row!;
}

async function auditActions(booted: Booted, transactionId: string): Promise<string[]> {
  await flushAudit(booted.e2e.app);
  const rows = await dbOf(booted)
    .select({ action: auditLog.action })
    .from(auditLog)
    .where(sql`${auditLog.after}->>'transactionId' = ${transactionId}`);
  return rows.map(({ action }) => action).sort();
}

async function outboxTopics(booted: Booted, transactionId: string): Promise<string[]> {
  const rows = await dbOf(booted)
    .select({ topic: eventOutbox.topic })
    .from(eventOutbox)
    .where(
      and(
        sql`${eventOutbox.topic} like 'wallet.manual_adjustment.%'`,
        sql`${eventOutbox.payload}->>'transactionId' = ${transactionId}`,
      ),
    );
  return rows.map(({ topic }) => topic).sort();
}

async function transactionIdOf(res: Response): Promise<string> {
  expect(res.status).toBe(200);
  const body = (await res.json()) as { transactionId: string; status: string };
  return body.transactionId;
}

describe('manual adjustment approval above the approval threshold', () => {
  let booted: Booted;

  beforeAll(async () => {
    booted = await bootWithThreshold(true);
  }, 180_000);

  afterAll(() => closeE2e(booted.e2e));

  async function fund(player: Player, amount: string) {
    expect((await adjust(booted.first, player, { amount })).status).toBe(200);
  }

  async function requestHeld(player: Player, input: Adjustment) {
    const res = await adjust(booted.first, player, input);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { transactionId: string; status: string };
    expect(body.status).toBe('pending');
    return body.transactionId;
  }

  it('applies an adjustment at the threshold immediately, as one completed transaction', async () => {
    const player = await newPlayer(booted);
    const res = await adjust(booted.first, player, { amount: THRESHOLD });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { transactionId: string; status: string };

    expect(body.status).toBe('completed');
    expect(await balanceOf(booted, player)).toBe(THRESHOLD);
    const row = await rowOf(booted, body.transactionId);
    expect(row.status).toBe('completed');
    expect(row.reviewedBy).toBe(booted.firstId);
    expect(row.requestedBy).toBe(booted.firstId);
    expect(await auditActions(booted, body.transactionId)).toEqual([
      'wallet.manual_adjustment.created',
    ]);
    expect(await outboxTopics(booted, body.transactionId)).toEqual([
      'wallet.manual_adjustment.created',
    ]);
  });

  it('holds an adjustment above the threshold with no balance movement and records the request', async () => {
    const player = await newPlayer(booted);
    const key = randomUUID();
    const transactionId = await requestHeld(player, { amount: '1000.01', idempotencyKey: key });

    expect(await balanceOf(booted, player)).toBe('0');
    const row = await rowOf(booted, transactionId);
    expect(row).toMatchObject({
      status: 'pending',
      type: 'manual_credit',
      direction: 'credit',
      requestedBy: booted.firstId,
      reviewedBy: null,
      reviewedAt: null,
      balanceAfter: null,
    });
    expect(await auditActions(booted, transactionId)).toEqual([
      'wallet.manual_adjustment.requested',
    ]);
    expect(await outboxTopics(booted, transactionId)).toEqual([
      'wallet.manual_adjustment.requested',
    ]);

    const replay = await adjust(booted.first, player, { amount: '1000.01', idempotencyKey: key });
    expect(await transactionIdOf(replay)).toBe(transactionId);
    const reused = await adjust(booted.first, player, { amount: '2000', idempotencyKey: key });
    expect(reused.status).toBe(409);
    expect(await balanceOf(booted, player)).toBe('0');
  });

  it('measures the threshold in USD for another currency and refuses to decide without a rate', async () => {
    const player = await newPlayer(booted);
    const applied = await adjust(booted.first, player, { amount: '500', currency: 'BTC' });
    expect(((await applied.json()) as { status: string }).status).toBe('completed');
    const held = await adjust(booted.first, player, { amount: '501', currency: 'BTC' });
    expect(((await held.json()) as { status: string }).status).toBe('pending');
    expect(await balanceOf(booted, player, 'BTC')).toBe('500');

    const unpriced = await adjust(booted.first, player, {
      amount: '1',
      currency: TEST_UNPRICED_CURRENCY,
    });
    expect(unpriced.status).toBe(503);
    const rows = await dbOf(booted)
      .select({ id: walletTransaction.id })
      .from(walletTransaction)
      .where(eq(walletTransaction.currency, TEST_UNPRICED_CURRENCY));
    expect(rows).toHaveLength(0);
  });

  it('lets a different admin approve, applying the credit exactly once', async () => {
    const player = await newPlayer(booted);
    const transactionId = await requestHeld(player, { amount: '5000' });

    const approved = await booted.second.post(
      `/wallet/manual-adjustments/${transactionId}/approve`,
    );
    expect(approved.status).toBe(200);
    expect(await approved.json()).toEqual({ transactionId, status: 'completed' });
    expect(await balanceOf(booted, player)).toBe('5000');
    const row = await rowOf(booted, transactionId);
    expect(row).toMatchObject({ status: 'completed', requestedBy: booted.firstId });
    expect(row.reviewedBy).not.toBe(booted.firstId);
    expect(Number(row.balanceAfter)).toBe(5000);
    expect(await auditActions(booted, transactionId)).toEqual([
      'wallet.manual_adjustment.approved',
      'wallet.manual_adjustment.created',
      'wallet.manual_adjustment.requested',
    ]);
    expect(await outboxTopics(booted, transactionId)).toEqual([
      'wallet.manual_adjustment.approved',
      'wallet.manual_adjustment.created',
      'wallet.manual_adjustment.requested',
    ]);

    const repeated = await booted.second.post(
      `/wallet/manual-adjustments/${transactionId}/approve`,
    );
    expect(repeated.status).toBe(200);
    expect(await repeated.json()).toEqual({ transactionId, status: 'completed' });
    const rejectAfter = await booted.second.post(
      `/wallet/manual-adjustments/${transactionId}/reject`,
      { reason: 'too late' },
    );
    expect(rejectAfter.status).toBe(409);
    expect(await balanceOf(booted, player)).toBe('5000');
    expect(await outboxTopics(booted, transactionId)).toHaveLength(3);
  });

  it('refuses the requester approving their own adjustment and leaves it pending', async () => {
    const player = await newPlayer(booted);
    const transactionId = await requestHeld(player, { amount: '5000' });

    const res = await booted.first.post(`/wallet/manual-adjustments/${transactionId}/approve`);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { data: { reason: string } }).data.reason).toBe(
      'manual_adjustment_self_approval',
    );
    expect((await rowOf(booted, transactionId)).status).toBe('pending');
    expect(await balanceOf(booted, player)).toBe('0');
  });

  it('applies once when two approvals by one admin race, answering both with the same result', async () => {
    const player = await newPlayer(booted);
    const transactionId = await requestHeld(player, { amount: '2500' });

    const outcomes = await Promise.all([
      booted.second.post(`/wallet/manual-adjustments/${transactionId}/approve`),
      booted.second.post(`/wallet/manual-adjustments/${transactionId}/approve`),
    ]);

    expect(outcomes.map((res) => res.status)).toEqual([200, 200]);
    expect(await balanceOf(booted, player)).toBe('2500');
    expect(await outboxTopics(booted, transactionId)).toEqual([
      'wallet.manual_adjustment.approved',
      'wallet.manual_adjustment.created',
      'wallet.manual_adjustment.requested',
    ]);
  });

  it('rejects without applying anything, lets the requester cancel their own, and closes the row', async () => {
    const player = await newPlayer(booted);
    const byOther = await requestHeld(player, { amount: '5000' });
    const rejected = await booted.second.post(`/wallet/manual-adjustments/${byOther}/reject`, {
      reason: 'extra zeros',
    });
    expect(rejected.status).toBe(200);
    expect(await rejected.json()).toEqual({ transactionId: byOther, status: 'rejected' });
    expect(await rowOf(booted, byOther)).toMatchObject({
      status: 'rejected',
      reviewReason: 'extra zeros',
    });
    expect(await auditActions(booted, byOther)).toEqual([
      'wallet.manual_adjustment.rejected',
      'wallet.manual_adjustment.requested',
    ]);
    expect(await outboxTopics(booted, byOther)).toEqual([
      'wallet.manual_adjustment.rejected',
      'wallet.manual_adjustment.requested',
    ]);

    const approveAfter = await booted.second.post(`/wallet/manual-adjustments/${byOther}/approve`);
    const rejectAgain = await booted.second.post(`/wallet/manual-adjustments/${byOther}/reject`, {
      reason: 'again',
    });
    const rejectByRequester = await booted.first.post(
      `/wallet/manual-adjustments/${byOther}/reject`,
      { reason: 'again' },
    );
    expect([approveAfter.status, rejectAgain.status, rejectByRequester.status]).toEqual([
      409, 200, 409,
    ]);
    expect(await auditActions(booted, byOther)).toHaveLength(2);

    const own = await requestHeld(player, { amount: '6000' });
    const cancelled = await booted.first.post(`/wallet/manual-adjustments/${own}/reject`, {
      reason: 'wrong player',
    });
    expect(cancelled.status).toBe(200);
    expect(await balanceOf(booted, player)).toBe('0');
  });

  it('refuses a debit at approval when the balance no longer covers it and keeps it pending', async () => {
    const player = await newPlayer(booted);
    await fund(player, '100');
    const transactionId = await requestHeld(player, { direction: 'debit', amount: '2000' });

    const res = await booted.second.post(`/wallet/manual-adjustments/${transactionId}/approve`);
    expect(res.status).toBe(400);
    expect((await rowOf(booted, transactionId)).status).toBe('pending');
    expect(await balanceOf(booted, player)).toBe('100');

    await fund(player, '1000');
    await fund(player, '1000');
    const retry = await booted.second.post(`/wallet/manual-adjustments/${transactionId}/approve`);
    expect(retry.status).toBe(200);
    expect(await balanceOf(booted, player)).toBe('100');
  });

  it('lists only held adjustments, oldest first, to super admins only', async () => {
    const player = await newPlayer(booted);
    const held = await requestHeld(player, { amount: '7000', reason: 'bulk fix' });
    const decided = await requestHeld(player, { amount: '7001' });
    expect(
      (await booted.second.post(`/wallet/manual-adjustments/${decided}/reject`, { reason: 'no' }))
        .status,
    ).toBe(200);

    const res = await booted.second.get('/wallet/manual-adjustments/pending?limit=100');
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      items: Array<Record<string, unknown>>;
      total: number;
    };
    const mine = body.items.filter((item) => item['userId'] === player.userId);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      transactionId: held,
      playerId: player.playerId,
      direction: 'credit',
      currency: 'USD',
      reason: 'bulk fix',
      requestedBy: booted.firstId,
    });
    expect(Number(mine[0]!['amount'])).toBe(7000);
    expect(Number(mine[0]!['pivotAmount'])).toBe(7000);
    expect(mine[0]!['pivotCurrency']).toBe('USD');
    expect(body.total).toBe(body.items.length);

    const asPlayer = await player.client.get('/wallet/manual-adjustments/pending');
    const approveAsPlayer = await player.client.post(`/wallet/manual-adjustments/${held}/approve`);
    const rejectAsPlayer = await player.client.post(`/wallet/manual-adjustments/${held}/reject`, {
      reason: 'no',
    });
    expect([asPlayer.status, approveAsPlayer.status, rejectAsPlayer.status]).toEqual([
      403, 403, 403,
    ]);
    expect((await rowOf(booted, held)).status).toBe('pending');
  });

  it('keeps held and rejected adjustments out of the player history and shows staff every status', async () => {
    const player = await newPlayer(booted);
    const completed = await transactionIdOf(await adjust(booted.first, player, { amount: '10' }));
    const held = await requestHeld(player, { amount: '5000' });
    const rejected = await requestHeld(player, { amount: '5001' });
    expect(
      (
        await booted.second.post(`/wallet/manual-adjustments/${rejected}/reject`, {
          reason: 'internal note',
        })
      ).status,
    ).toBe(200);

    const history = await player.client.get('/wallet/transactions?limit=100');
    const seen = ((await history.json()) as { items: Array<{ id: string }> }).items.map(
      ({ id }) => id,
    );
    expect(seen).toContain(completed);
    expect(seen).not.toContain(held);
    expect(seen).not.toContain(rejected);

    const staff = await booted.first.get(`/wallet/transactions/${player.userId}?limit=100`);
    const staffSeen = ((await staff.json()) as { items: Array<{ id: string }> }).items.map(
      ({ id }) => id,
    );
    expect(staffSeen).toEqual(expect.arrayContaining([completed, held, rejected]));
  });

  it('refuses to decide a held row that records no requester', async () => {
    const player = await newPlayer(booted);
    await fund(player, '1');
    const [walletRow] = await dbOf(booted)
      .select({ id: wallet.id })
      .from(wallet)
      .where(eq(wallet.userId, player.userId));
    const [row] = await dbOf(booted)
      .insert(walletTransaction)
      .values({
        walletId: walletRow!.id,
        type: 'manual_credit',
        direction: 'credit',
        amount: '5000',
        currency: 'USD',
        status: 'pending',
      })
      .returning({ id: walletTransaction.id });

    const approve = await booted.second.post(`/wallet/manual-adjustments/${row!.id}/approve`);
    const reject = await booted.second.post(`/wallet/manual-adjustments/${row!.id}/reject`, {
      reason: 'no',
    });
    expect([approve.status, reject.status]).toEqual([409, 409]);
    expect(((await approve.json()) as { data: { reason: string } }).data.reason).toBe(
      'manual_adjustment_requester_missing',
    );
    expect((await rowOf(booted, row!.id)).status).toBe('pending');
    expect(await balanceOf(booted, player)).toBe('1');
  });

  it('lets a stuck withdrawal be settled by a manual credit only once that credit is completed', async () => {
    const player = await newPlayer(booted);
    await fund(player, '1');
    const [walletRow] = await dbOf(booted)
      .select({ id: wallet.id })
      .from(wallet)
      .where(eq(wallet.userId, player.userId));
    const [withdrawal] = await dbOf(booted)
      .insert(walletTransaction)
      .values({
        walletId: walletRow!.id,
        type: 'withdrawal',
        direction: 'debit',
        amount: '5000',
        currency: 'USD',
        status: 'processing',
      })
      .returning({ id: walletTransaction.id });
    const held = await requestHeld(player, { amount: '5000' });
    const [finding] = await dbOf(booted)
      .insert(walletReconciliationFinding)
      .values({
        runId: randomUUID(),
        providerName: 'test-provider',
        kind: 'unknown_at_provider',
        currency: 'USD',
        amount: '5000',
        externalId: randomUUID(),
        transactionId: withdrawal!.id,
      })
      .returning({ id: walletReconciliationFinding.id });
    const resolve = () =>
      booted.first.post(`/wallet/reconciliation/${finding!.id}/resolve`, {
        resolution: { outcome: 'credited', transactionId: held },
      });

    const refused = await resolve();
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { data: { reason: string } }).data.reason).toBe(
      'credit_not_completed',
    );

    expect((await booted.second.post(`/wallet/manual-adjustments/${held}/approve`)).status).toBe(
      200,
    );
    expect((await resolve()).status).toBe(200);
  });

  it('answers an unknown adjustment with 404 and names a too-large amount distinctly', async () => {
    const unknown = await booted.second.post(`/wallet/manual-adjustments/${randomUUID()}/approve`);
    expect(unknown.status).toBe(404);

    const player = await newPlayer(booted);
    const tooLarge = await adjust(booted.first, player, { amount: '99999999999999999999999' });
    expect(tooLarge.status).toBe(400);
    expect(await tooLarge.text()).toContain(MONEY_AMOUNT_TOO_LARGE_MESSAGE);
    const malformed = await adjust(booted.first, player, { amount: '12,5' });
    expect(malformed.status).toBe(400);
    expect(await malformed.text()).not.toContain(MONEY_AMOUNT_TOO_LARGE_MESSAGE);
  });
});

describe('manual adjustment with no approval threshold configured', () => {
  let booted: Booted;

  beforeAll(async () => {
    booted = await bootWithThreshold(false);
  }, 180_000);

  afterAll(() => closeE2e(booted.e2e));

  it('applies any amount immediately as before', async () => {
    const player = await newPlayer(booted);
    const res = await adjust(booted.first, player, { amount: '9999999' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { transactionId: string; status: string };

    expect(body.status).toBe('completed');
    expect(await balanceOf(booted, player)).toBe('9999999');
    const pending = await booted.second.get('/wallet/manual-adjustments/pending');
    expect(((await pending.json()) as { total: number }).total).toBe(0);
  });
});
