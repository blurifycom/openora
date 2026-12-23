import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { PlatformConfig, SwapAdapter } from '@openora/core/contracts';
import { migrate as migrateAudit } from '@openora/core/audit/migrate';
import { auditLog } from '@openora/core/audit/schema';
import { AuditService, drainAuditOutbox } from '@openora/core/audit/server';
import { migrate as migrateServer } from '@openora/core/server/migrate';
import { createTestDb, type TestDb } from '@openora/core/testing';
import {
  makeEventBus,
  makeIdentityReader,
  makePaymentProviderRegistry,
  makeWithdrawalPorts,
  mock,
} from './mock.js';
import { migrate } from '../../migrate.js';
import {
  wallet,
  walletBalance,
  walletReconciliationFinding,
  walletTransaction,
  type Wallet,
  type WalletTransaction,
} from '../../schema/index.js';
import { ReconciliationService } from '../reconciliation.service.js';
import { SwapService } from '../swap.service.js';
import { WalletService } from '../wallet.service.js';

const platformConfig = mock<PlatformConfig>({
  wallet: {
    reconciliation: {
      cron: '0 * * * *',
      lookbackHours: 24,
      batchSize: 200,
      stuckAfterMinutes: 60,
      staleRunAfterMinutes: 30,
      alertThreshold: 10,
      outboxLagAlertMinutes: 5,
      deadLetterAlertThreshold: 0,
    },
  },
});

const HOURS_AGO = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000);
const EXTERNAL_ID = 'desk-fill-1';

type FindExecution = NonNullable<SwapAdapter['findExecution']>;

let db: TestDb;

beforeEach(async () => {
  db = await createTestDb([migrateServer, migrateAudit, migrate]);
});

afterEach(async () => {
  await db.drop();
});

function makeServices(adapter: Partial<SwapAdapter> = {}) {
  const audit = new AuditService(db.drizzle, makeEventBus(), makeIdentityReader());
  const paymentProviders = makePaymentProviderRegistry();
  const swap = new SwapService({
    drizzle: db.drizzle,
    events: makeEventBus(),
    adapter: {
      getQuote: async () => null,
      execute: async () => {
        throw new Error('execute must not be reached');
      },
      ...adapter,
    },
    audit,
    platformConfig,
  });
  const reconciliation = new ReconciliationService({
    drizzle: db.drizzle,
    events: makeEventBus(),
    wallet: new WalletService({
      ...makeWithdrawalPorts(),
      drizzle: db.drizzle,
      events: makeEventBus(),
      payment: mock(),
      paymentProviders,
      audit,
      identityReader: makeIdentityReader(),
      platformConfig,
    }),
    paymentProviders,
    audit,
    identityReader: makeIdentityReader(),
    platformConfig,
    recoverSwap: (out) => swap.recoverStaleSwap(out),
  });
  return { reconciliation, swap };
}

async function seedWallet(btc: string) {
  const [row] = await db.drizzle.db
    .insert(wallet)
    .values({ userId: randomUUID(), currency: 'USD' })
    .returning();
  if (!row) {
    throw new Error('seedWallet: no wallet row');
  }
  await db.drizzle.db
    .insert(walletBalance)
    .values({ walletId: row.id, currency: 'BTC', amount: btc });
  return row;
}

async function seedProcessingSwap(createdAt = HOURS_AGO(2)) {
  const owner = await seedWallet('4');
  const [out] = await db.drizzle.db
    .insert(walletTransaction)
    .values({
      walletId: owner.id,
      type: 'swap_out',
      amount: '1',
      currency: 'BTC',
      status: 'processing',
      direction: 'debit',
      balanceAfter: '4',
      idempotencyKey: randomUUID(),
      metadata: JSON.stringify({ toCurrency: 'USDT', quoteId: 'quote-1' }),
      createdAt,
    })
    .returning();
  if (!out) {
    throw new Error('seedProcessingSwap: no transaction row');
  }
  return { owner, out };
}

async function swapOut(id: WalletTransaction['id']) {
  const [row] = await db.drizzle.db
    .select()
    .from(walletTransaction)
    .where(eq(walletTransaction.id, id));
  if (!row) {
    throw new Error(`swapOut: no transaction ${id}`);
  }
  return row;
}

async function balances(walletId: Wallet['id']) {
  const rows = await db.drizzle.db
    .select()
    .from(walletBalance)
    .where(eq(walletBalance.walletId, walletId));
  return Object.fromEntries(rows.map((row) => [row.currency, Number(row.amount)]));
}

async function legs(walletId: Wallet['id']) {
  const rows = await db.drizzle.db
    .select()
    .from(walletTransaction)
    .where(eq(walletTransaction.walletId, walletId));
  return rows.map((row) => `${row.type}:${row.status}`).sort();
}

async function audits(resourceId: WalletTransaction['id']) {
  await drainAuditOutbox(db.drizzle.db);
  return db.drizzle.db
    .select({ action: auditLog.action, actorType: auditLog.actorType, after: auditLog.after })
    .from(auditLog)
    .where(eq(auditLog.resourceId, resourceId));
}

function findingsOf(transactionId: WalletTransaction['id']) {
  return db.drizzle.db
    .select({ kind: walletReconciliationFinding.kind, status: walletReconciliationFinding.status })
    .from(walletReconciliationFinding)
    .where(eq(walletReconciliationFinding.transactionId, transactionId));
}

const filled: FindExecution = async () => ({
  status: 'completed',
  externalId: EXTERNAL_ID,
  toAmount: '50000',
});
const neverFilled: FindExecution = async () => ({ status: 'failed' });

describe('a swap interrupted between its debit and its credit', () => {
  it('is credited by the next cycle when the desk says it filled', async () => {
    const { owner, out } = await seedProcessingSwap();
    const findExecution = vi.fn(filled);
    const { reconciliation } = makeServices({ findExecution });

    await reconciliation.runCycle();

    expect(findExecution).toHaveBeenCalledWith({
      idempotencyKey: out.id,
      userId: owner.userId,
      externalId: undefined,
      quoteId: 'quote-1',
      fromCurrency: 'BTC',
      toCurrency: 'USDT',
      fromAmount: out.amount,
    });
    expect(await balances(owner.id)).toEqual({ BTC: 4, USDT: 50000 });
    expect(await legs(owner.id)).toEqual(['swap_in:completed', 'swap_out:completed']);
    expect(await audits(out.id)).toEqual([
      expect.objectContaining({
        action: 'wallet.swap.completed',
        actorType: 'system',
        after: expect.objectContaining({ externalId: EXTERNAL_ID, source: 'reconciliation' }),
      }),
    ]);
    expect(await findingsOf(out.id)).toEqual([]);
  });

  it('is refunded by the next cycle when the desk says it never will fill', async () => {
    const { owner, out } = await seedProcessingSwap();
    const { reconciliation } = makeServices({ findExecution: neverFilled });

    await reconciliation.runCycle();

    expect(await balances(owner.id)).toEqual({ BTC: 5 });
    expect(await legs(owner.id)).toContain('swap_out:failed');
    expect(await audits(out.id)).toEqual([
      expect.objectContaining({
        action: 'wallet.swap.refunded',
        actorType: 'system',
        after: expect.objectContaining({ source: 'reconciliation' }),
      }),
    ]);
    expect(await findingsOf(out.id)).toEqual([]);
  });

  it.each<[string, Partial<SwapAdapter>]>([
    ['the desk cannot tell', { findExecution: async () => ({ status: 'unresolved' }) }],
    [
      'the desk reports a fill without a usable amount',
      {
        findExecution: async () => ({
          status: 'completed',
          externalId: EXTERNAL_ID,
          toAmount: '0',
        }),
      },
    ],
    [
      'the desk lookup fails',
      {
        findExecution: async () => {
          throw new Error('desk unreachable');
        },
      },
    ],
    ['the desk has no lookup', {}],
  ])('stays with staff and moves nothing when %s', async (_case, adapter) => {
    const { owner, out } = await seedProcessingSwap();
    const { reconciliation } = makeServices(adapter);

    await reconciliation.runCycle();

    expect(await balances(owner.id)).toEqual({ BTC: 4 });
    expect(await legs(owner.id)).toEqual(['swap_out:processing']);
    expect(await findingsOf(out.id)).toEqual([{ kind: 'stuck_swap', status: 'open' }]);
  });

  it('closes the finding staff already had once the desk can answer', async () => {
    const { out } = await seedProcessingSwap();
    await makeServices().reconciliation.runCycle();
    expect(await findingsOf(out.id)).toEqual([{ kind: 'stuck_swap', status: 'open' }]);

    await makeServices({ findExecution: filled }).reconciliation.runCycle();

    expect(await findingsOf(out.id)).toEqual([{ kind: 'stuck_swap', status: 'resolved' }]);
  });

  it('is not asked about while it is younger than the stuck cutoff', async () => {
    const { owner } = await seedProcessingSwap(new Date());
    const findExecution = vi.fn(neverFilled);

    await makeServices({ findExecution }).reconciliation.runCycle();

    expect(findExecution).not.toHaveBeenCalled();
    expect(await legs(owner.id)).toEqual(['swap_out:processing']);
  });

  it('is credited once when the cycle, a webhook and a second worker finish it together', async () => {
    const { owner, out } = await seedProcessingSwap();
    await db.drizzle.db
      .update(walletTransaction)
      .set({ providerRefId: EXTERNAL_ID })
      .where(eq(walletTransaction.id, out.id));
    const { reconciliation, swap } = makeServices({ findExecution: filled });

    await Promise.all([
      reconciliation.runCycle(),
      swap.recoverStaleSwap(out),
      swap.recoverStaleSwap(out),
      swap.reconcileSwapStatus({
        kind: 'swap',
        externalId: EXTERNAL_ID,
        status: 'completed',
        toAmount: '50000',
      }),
    ]);

    expect(await balances(owner.id)).toEqual({ BTC: 4, USDT: 50000 });
    expect(await legs(owner.id)).toEqual(['swap_in:completed', 'swap_out:completed']);
    expect(await audits(out.id)).toHaveLength(1);
  });

  it('tells the live request the truth when it was refunded before the desk answered', async () => {
    const owner = await seedWallet('5');
    const recovered: string[] = [];
    const { swap } = makeServices({
      findExecution: neverFilled,
      execute: async ({ idempotencyKey }) => {
        recovered.push(await swap.recoverStaleSwap(await swapOut(idempotencyKey)));
        return { externalId: EXTERNAL_ID, status: 'completed', toAmount: '50000' };
      },
    });

    const live = await swap.swap({
      userId: owner.userId,
      fromCurrency: 'BTC',
      toCurrency: 'USDT',
      fromAmount: '1',
      idempotencyKey: randomUUID(),
    });

    expect(recovered).toEqual(['failed']);
    expect(live).toMatchObject({ status: 'failed', toAmount: null });
    expect(await balances(owner.id)).toEqual({ BTC: 5 });
    expect((await audits(live.transactionId)).map((row) => row.action).sort()).toEqual([
      'wallet.swap.fill_after_refund',
      'wallet.swap.refunded',
    ]);
    expect(await findingsOf(live.transactionId)).toEqual([
      { kind: 'status_mismatch', status: 'open' },
    ]);
  });

  it.each([
    ['with the filled amount', '50000'],
    ['without a filled amount', undefined],
  ])(
    'goes to staff once when the desk repeats a fill %s after the refund',
    async (_case, toAmount) => {
      const { owner, out } = await seedProcessingSwap();
      const { reconciliation, swap } = makeServices({
        findExecution: async () => ({ status: 'failed', externalId: EXTERNAL_ID }),
      });
      await reconciliation.runCycle();
      const fill = {
        kind: 'swap',
        externalId: EXTERNAL_ID,
        status: 'completed',
        toAmount,
      } as const;

      await swap.reconcileSwapStatus(fill);
      await Promise.all([swap.reconcileSwapStatus(fill), swap.reconcileSwapStatus(fill)]);
      await reconciliation.runCycle();

      expect(await balances(owner.id)).toEqual({ BTC: 5 });
      expect(await findingsOf(out.id)).toEqual([{ kind: 'status_mismatch', status: 'open' }]);
      expect((await audits(out.id)).map((row) => row.action).sort()).toEqual([
        'wallet.swap.fill_after_refund',
        'wallet.swap.refunded',
      ]);
    },
  );
});
