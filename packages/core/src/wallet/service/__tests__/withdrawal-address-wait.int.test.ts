import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PlatformConfig } from '@openora/core/contracts';
import { migrate as migrateAudit } from '@openora/core/audit/migrate';
import { auditOutboxWriter } from '@openora/core/audit/server';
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
import { createWithdrawalAddress } from '../address-book/create-withdrawal-address.js';
import { listWithdrawalAddresses } from '../address-book/list-withdrawal-addresses.js';
import { type WalletDeps } from '../shared/deps.js';

const HOUR_MS = 60 * 60 * 1000;

const ADDRESS = {
  label: 'Cold storage',
  currency: 'BTC',
  network: 'SEGWIT',
  address: 'tb1qu489p0yjf7hnl4lsslw2nnvptwmn98kq6zmn69',
};

let db: TestDb;

beforeEach(async () => {
  db = await createTestDb([migrateServer, migrateAudit, migrate]);
});

afterEach(async () => {
  await db.drop();
});

function makeWallet(wallet: PlatformConfig['wallet']) {
  return {
    ...makeWithdrawalPorts(),
    drizzle: db.drizzle,
    events: makeEventBus(),
    payment: mock(),
    paymentProviders: makePaymentProviderRegistry(),
    audit: auditOutboxWriter(db.drizzle),
    identityReader: makeIdentityReader(),
    platformConfig: mock<PlatformConfig>({ wallet }),
  } satisfies WalletDeps;
}

const waitOf = (address: { createdAt: string; usableFrom: string }) =>
  new Date(address.usableFrom).getTime() - new Date(address.createdAt).getTime();

describe('withdrawal address wait', () => {
  it('makes a new address usable 24 hours after it is saved by default', async () => {
    const wallet = makeWallet(undefined);
    const userId = randomUUID();

    const created = await createWithdrawalAddress(wallet, userId, ADDRESS);
    const [listed] = await listWithdrawalAddresses(wallet, userId);

    expect(waitOf(created)).toBe(24 * HOUR_MS);
    expect(listed && waitOf(listed)).toBe(24 * HOUR_MS);
  });

  it('makes a new address usable at once when the operator sets no wait', async () => {
    const wallet = makeWallet({ withdrawalAddressWaitHours: 0 });
    const userId = randomUUID();

    const created = await createWithdrawalAddress(wallet, userId, ADDRESS);
    const [listed] = await listWithdrawalAddresses(wallet, userId);

    expect(created.usableFrom).toBe(created.createdAt);
    expect(listed?.usableFrom).toBe(listed?.createdAt);
  });
});
