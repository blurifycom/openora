import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { inArray } from 'drizzle-orm';
import { DEFAULT_PAYMENT_PROVIDER } from '@openora/core/contracts';
import { migrate as migrateServer } from '@openora/core/server/migrate';
import { createTestDb, type TestDb } from '@openora/core/testing';
import {
  makeAuditWriter,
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
  type WalletTransaction,
} from '../../schema/index.js';
import { createReconciliationDeps } from '../reconciliation/deps.js';
import { runLedgerInvariantCheck } from '../ledger-invariant/run-ledger-invariant-check.js';
import { type WalletDeps } from '../shared/deps.js';

const NO_GRACE = 0;
const DEPOSIT = '10';
const FAILED_WITHDRAWAL = '3';
const PROVIDER_REF = 'vendor-ref-1';

let db: TestDb;

beforeEach(async () => {
  db = await createTestDb([migrateServer, migrate]);
});

afterEach(async () => {
  await db.drop();
});

function makeReconciliation() {
  const audit = makeAuditWriter();
  const paymentProviders = makePaymentProviderRegistry();
  const walletService = {
    ...makeWithdrawalPorts(),
    drizzle: db.drizzle,
    events: makeEventBus(),
    payment: mock(),
    paymentProviders,
    audit,
    identityReader: makeIdentityReader(),
  } satisfies WalletDeps;
  return createReconciliationDeps({
    drizzle: db.drizzle,
    events: makeEventBus(),
    wallet: walletService,
    paymentProviders,
    audit,
    identityReader: makeIdentityReader(),
    ledgerBaselineGraceSeconds: NO_GRACE,
  });
}

async function seedFailedWithdrawalNamedByFinding(manualCreditStatus: WalletTransaction['status']) {
  const [walletRow] = await db.drizzle.db
    .insert(wallet)
    .values({ userId: randomUUID(), currency: 'USD' })
    .returning();
  const walletId = walletRow!.id;
  await db.drizzle.db.insert(walletTransaction).values({
    walletId,
    type: 'deposit',
    amount: DEPOSIT,
    currency: 'USD',
    status: 'completed',
    balanceAfter: DEPOSIT,
  });
  await db.drizzle.db.insert(walletTransaction).values({
    walletId,
    type: 'withdrawal',
    direction: 'debit',
    amount: FAILED_WITHDRAWAL,
    currency: 'USD',
    status: 'failed',
    providerName: DEFAULT_PAYMENT_PROVIDER,
    providerRefId: PROVIDER_REF,
    balanceAfter: '7',
  });
  const [manualCredit] = await db.drizzle.db
    .insert(walletTransaction)
    .values({
      walletId,
      type: 'manual_credit',
      direction: 'credit',
      amount: FAILED_WITHDRAWAL,
      currency: 'USD',
      status: manualCreditStatus,
      ...(manualCreditStatus === 'completed' ? { balanceAfter: '10' } : {}),
    })
    .returning();
  await db.drizzle.db.insert(walletReconciliationFinding).values({
    runId: randomUUID(),
    providerName: DEFAULT_PAYMENT_PROVIDER,
    kind: 'unknown_at_provider',
    status: 'resolved',
    externalId: PROVIDER_REF,
    transactionId: manualCredit!.id,
  });
  await db.drizzle.db.insert(walletBalance).values({ walletId, currency: 'USD', amount: DEPOSIT });
}

async function ledgerFindingCount(): Promise<number> {
  const reconciliation = makeReconciliation();
  const run = await runLedgerInvariantCheck(reconciliation);
  if (!run) {
    throw new Error('runLedgerInvariant: the run did not claim its slot');
  }
  const findings = await db.drizzle.db
    .select({ id: walletReconciliationFinding.id })
    .from(walletReconciliationFinding)
    .where(
      inArray(walletReconciliationFinding.kind, [
        'ledger_invariant_breach',
        'ledger_invariant_unchecked',
      ]),
    );
  return findings.length;
}

describe('a withdrawal settled by hand through a manual credit', () => {
  it('is not counted as moved money while the manual credit is still pending', async () => {
    await seedFailedWithdrawalNamedByFinding('pending');

    expect(await ledgerFindingCount()).toBe(0);
  });

  it('is counted as moved money once the manual credit is completed', async () => {
    await seedFailedWithdrawalNamedByFinding('completed');

    expect(await ledgerFindingCount()).toBe(0);
  });
});
