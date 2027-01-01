import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as z from 'zod';
import { WALLET_ASSET_CATALOG, type PaymentAssetDescription } from '@openora/core/contracts';
import { exchangeRateQuote } from '@openora/core/fx/schema/exchange-rate';
import { DRIZZLE } from '@openora/core/server';
import { PublicWalletAssetSchema, WalletAssetSchema } from '@openora/core/wallet/contract';
import {
  wallet,
  walletAsset,
  walletBalance,
  walletTransaction,
  walletWithdrawalAddress,
} from '@openora/core/wallet/schema';
import { registerAndMaterializePlayer, type TestClient } from '../index.js';
import {
  balanceOf,
  bootWalletE2e,
  closeWalletE2e,
  deliverWebhook,
  postWithdrawal,
  requestDepositAddress,
  waitForAudit,
  type WalletE2e,
} from './support/wallet.js';
import {
  describeCallsFor,
  PLAIN_PROVIDER,
  PLAIN_UNSUPPORTED_NETWORK,
  setProviderAsset,
  whitelistCallsFor,
} from './support/test-describing-adapter-plugin.js';

let e2e: WalletE2e;

beforeAll(async () => {
  e2e = await bootWalletE2e([
    {
      id: 'testing-describing-adapter',
      path: fileURLToPath(new URL('./support/test-describing-adapter-plugin.ts', import.meta.url)),
    },
  ]);
}, 60_000);

afterAll(() => closeWalletE2e(e2e));

const NEW_NETWORK = 'NOVELCHAIN';
const ASSETS = '/wallet/admin/assets';
const UNDESCRIBED = {
  decimals: null,
  networkLabel: null,
  addressFormat: null,
  nativeCurrency: null,
  nativeProviderAssetId: null,
  contractAddress: null,
};

const db = () => e2e.app.container.get(DRIZZLE).db;
const newCurrency = () =>
  Array.from(randomBytes(8), (byte) => String.fromCharCode(65 + (byte % 26))).join('');
const evmAddress = () => `0x${randomBytes(20).toString('hex')}`;

const descriptionOf = (
  currency: string,
  overrides: Partial<PaymentAssetDescription> = {},
): PaymentAssetDescription => ({
  currency,
  network: NEW_NETWORK,
  decimals: 6,
  networkLabel: 'Novel Chain',
  addressFormat: 'evm',
  nativeCurrency: 'NVL',
  nativeProviderAssetId: 'provider-nvl',
  contractAddress: `0x${'ab'.repeat(20)}`,
  ...overrides,
});

const metadataOf = ({
  currency: _currency,
  network: _network,
  ...metadata
}: PaymentAssetDescription) => metadata;

function newProviderAsset(currency: string, overrides: Partial<PaymentAssetDescription> = {}) {
  const providerAssetId = `asset-${randomUUID()}`;
  const description = descriptionOf(currency, overrides);
  setProviderAsset(providerAssetId, async () => description);
  return { providerAssetId, metadata: metadataOf(description) };
}

async function send(client: TestClient, method: 'post' | 'put', path: string, body: object) {
  const res = await client[method](path, { ...body });
  const json: unknown = await res.json();
  return { status: res.status, body: json };
}

const createAsset = (currency: string, providerAssetId: string, overrides: object = {}) =>
  send(e2e.admin, 'post', ASSETS, {
    currency,
    network: NEW_NETWORK,
    providerAssetId,
    minDeposit: '1',
    minWithdrawal: '1',
    withdrawalFee: '0',
    ...overrides,
  });

const updateAsset = (currency: string, changes: object) =>
  send(e2e.admin, 'put', `${ASSETS}/${currency}/${NEW_NETWORK}`, changes);

async function rowOf(currency: string) {
  const [row] = await db().select().from(walletAsset).where(eq(walletAsset.currency, currency));
  return row;
}

async function describedAsset(overrides: Partial<PaymentAssetDescription> = {}, input = {}) {
  const currency = newCurrency();
  const asset = newProviderAsset(currency, overrides);
  const created = await createAsset(currency, asset.providerAssetId, input);
  expect(created.status).toBe(200);
  return { currency, ...asset, created: WalletAssetSchema.parse(created.body) };
}

async function plainAsset(currency = newCurrency()) {
  const created = await createAsset(currency, `plain-${currency}`, {
    providerName: PLAIN_PROVIDER,
  });
  expect(created.status).toBe(200);
  return { currency, created: WalletAssetSchema.parse(created.body) };
}

const newPlayer = () =>
  registerAndMaterializePlayer(e2e.app, { email: `asset-${randomUUID()}@e2e.test` });

const saveAddress = (client: TestClient, currency: string, address: string) =>
  send(client, 'post', '/wallet/withdrawal-addresses', {
    label: 'payout',
    currency,
    network: NEW_NETWORK,
    address,
    currentPassword: 'password1234',
  });

async function fundedPlayer(currency: string) {
  await db().insert(exchangeRateQuote).values({
    baseCurrency: currency,
    quoteCurrency: 'USD',
    rate: '1.5',
    providerAsOf: new Date(),
  });
  const player = await newPlayer();
  const address = await requestDepositAddress(player.client, currency, NEW_NETWORK);
  const funded = await deliverWebhook(e2e, {
    kind: 'deposit',
    address,
    network: NEW_NETWORK,
    amount: '100',
    currency,
    txHash: `hash-${randomUUID()}`,
    externalId: randomUUID(),
  });
  expect(funded.status).toBe(200);
  const destinationAddress = evmAddress();
  const saved = await saveAddress(player.client, currency, destinationAddress);
  expect(saved.status).toBe(200);
  await db()
    .update(walletWithdrawalAddress)
    .set({ createdAt: new Date(Date.now() - 48 * 60 * 60 * 1000) })
    .where(eq(walletWithdrawalAddress.userId, player.userId));
  return { ...player, currency, destinationAddress };
}

const withdraw = (player: Awaited<ReturnType<typeof fundedPlayer>>, overrides: object) =>
  postWithdrawal(player.client, player, { network: NEW_NETWORK, ...overrides });

const withdrawalsIn = (currency: string) =>
  db()
    .select({ id: walletTransaction.id })
    .from(walletTransaction)
    .where(and(eq(walletTransaction.currency, currency), eq(walletTransaction.type, 'withdrawal')));

const setWithdrawalStatus = (currency: string, status: 'pending' | 'completed') =>
  db()
    .update(walletTransaction)
    .set({ status })
    .where(and(eq(walletTransaction.currency, currency), eq(walletTransaction.type, 'withdrawal')));

const removePair = (currency: string) =>
  db().delete(walletAsset).where(eq(walletAsset.currency, currency));

async function settlesBeforeLockWait(request: Promise<unknown>, blockedQuery: string) {
  let settled = false;
  const settle = () => {
    settled = true;
  };
  void request.then(settle, settle);
  await vi.waitFor(
    async () => {
      const { rows } = await db().execute<{ waiting: number }>(
        sql`select count(*)::int as waiting from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'
              and query ilike ${`%${blockedQuery}%`}`,
      );
      expect(settled || rows[0]?.waiting === 1).toBe(true);
    },
    { timeout: 10_000, interval: 50 },
  );
  return settled;
}

describe('creating a pair the provider describes', () => {
  it('stores what the provider says on a network core has no rule for, audits it and lists it', async () => {
    const { currency, metadata, created } = await describedAsset();

    expect(created).toMatchObject(metadata);
    expect(await rowOf(currency)).toMatchObject(metadata);
    const [audited] = await waitForAudit(e2e, 'wallet.wallet_asset.created', created.id);
    expect(audited?.after).toMatchObject(metadata);

    const res = await (await newPlayer()).client.get('/wallet/assets');
    const listed: unknown = await res.json();
    const shown = z.array(z.looseObject({ currency: z.string() })).parse(listed);
    const publicAsset = shown.find((asset) => asset.currency === currency);
    expect(PublicWalletAssetSchema.strict().parse(publicAsset)).toMatchObject({
      decimals: 6,
      networkLabel: 'Novel Chain',
      addressFormat: 'evm',
    });
    expect(
      await e2e.app.container.get(WALLET_ASSET_CATALOG).get(currency, NEW_NETWORK),
    ).toMatchObject(metadata);
  });

  it('ignores descriptor values the client sends and keeps only its network label', async () => {
    const { currency, metadata } = await describedAsset(
      {},
      {
        decimals: 18,
        addressFormat: 'tron',
        nativeCurrency: 'EVIL',
        nativeProviderAssetId: 'evil',
        contractAddress: 'evil',
        networkLabel: 'Operator Name',
      },
    );

    expect(await rowOf(currency)).toMatchObject({ ...metadata, networkLabel: 'Operator Name' });
  });

  it.each([
    ['does not know the asset', async () => null, 409, undefined],
    [
      'is down',
      async () => {
        throw new Error('vendor secret detail');
      },
      503,
      'WALLET_ASSET_PROVIDER_UNAVAILABLE',
    ],
    [
      'answers with a malformed description',
      async () => descriptionOf('ABC', { decimals: -1 }),
      503,
      'WALLET_ASSET_PROVIDER_UNAVAILABLE',
    ],
    [
      'describes another currency',
      async () => descriptionOf('OTHER'),
      409,
      'WALLET_ASSET_MISMATCH',
    ],
  ])('writes nothing when the provider %s', async (_case, describeAsset, status, code) => {
    const currency = newCurrency();
    const providerAssetId = `asset-${randomUUID()}`;
    setProviderAsset(providerAssetId, describeAsset);

    const res = await createAsset(currency, providerAssetId);

    expect(res.status).toBe(status);
    if (code) {
      expect(res.body).toMatchObject({ data: { code } });
    }
    expect(JSON.stringify(res.body)).not.toContain('vendor secret detail');
    expect(await rowOf(currency)).toBeUndefined();
  });

  it('writes nothing when the provider describes the same currency on another network', async () => {
    const currency = newCurrency();
    const { providerAssetId } = newProviderAsset(currency, { network: 'ERC20' });

    const res = await createAsset(currency, providerAssetId);

    expect(res).toMatchObject({ status: 409, body: { data: { code: 'WALLET_ASSET_MISMATCH' } } });
    expect(await rowOf(currency)).toBeUndefined();
  });
});

describe('updating a pair', () => {
  it('replaces the stored values with those of the new provider asset, keeps the label and audits both', async () => {
    const { currency, metadata, created } = await describedAsset({}, { networkLabel: 'Our Name' });
    const next = newProviderAsset(currency, { decimals: 8, contractAddress: null });

    const res = await updateAsset(currency, { providerAssetId: next.providerAssetId });

    const expected = { ...next.metadata, networkLabel: 'Our Name' };
    expect(res.status).toBe(200);
    expect(await rowOf(currency)).toMatchObject({
      ...expected,
      providerAssetId: next.providerAssetId,
    });
    const [audited] = await waitForAudit(e2e, 'wallet.wallet_asset.updated', created.id);
    expect(audited?.before).toMatchObject({ ...metadata, networkLabel: 'Our Name' });
    expect(audited?.after).toMatchObject(expected);
  });

  it('makes no provider call for limits, the label or an unchanged provider asset', async () => {
    const { currency, providerAssetId, metadata } = await describedAsset();

    const res = await updateAsset(currency, {
      providerAssetId,
      minDeposit: '5',
      networkLabel: 'Renamed',
      decimals: 0,
    });

    expect(res.status).toBe(200);
    expect(describeCallsFor(providerAssetId)).toBe(1);
    expect(await rowOf(currency)).toMatchObject({ ...metadata, networkLabel: 'Renamed' });
  });

  it.each([
    ['unknown', async () => null, 409],
    ['unreachable', () => Promise.reject(new Error('down')), 503],
    ['a different currency', async () => descriptionOf('OTHER'), 409],
  ])('keeps the pair as it was when the new asset is %s', async (_case, describeAsset, status) => {
    const { currency } = await describedAsset();
    const before = await rowOf(currency);
    const providerAssetId = `asset-${randomUUID()}`;
    setProviderAsset(providerAssetId, describeAsset);

    const res = await updateAsset(currency, { providerAssetId, minDeposit: '7' });

    expect(res.status).toBe(status);
    expect(await rowOf(currency)).toEqual(before);
  });

  it('refuses an update whose provider asset was replaced while the provider answered', async () => {
    const { currency } = await describedAsset();
    const winner = newProviderAsset(currency, { decimals: 8 });
    const loserId = `asset-${randomUUID()}`;
    setProviderAsset(loserId, async () => {
      expect(
        (await updateAsset(currency, { providerAssetId: winner.providerAssetId })).status,
      ).toBe(200);
      return descriptionOf(currency, { decimals: 2 });
    });

    const res = await updateAsset(currency, { providerAssetId: loserId });

    expect(res).toMatchObject({ status: 409, body: { data: { code: 'WALLET_ASSET_CHANGED' } } });
    expect(await rowOf(currency)).toMatchObject({
      providerAssetId: winner.providerAssetId,
      decimals: 8,
    });
  });
});

describe('withdrawing from a described pair', () => {
  it('refuses an address in the wrong format before any provider call and saves a right one', async () => {
    const { currency } = await describedAsset();
    const { client, userId } = await newPlayer();
    const wrong = `T${randomBytes(16).toString('hex')}`;

    const refused = await saveAddress(client, currency, wrong);

    expect(refused).toMatchObject({
      status: 400,
      body: { data: { reason: 'withdrawal_address_invalid' } },
    });
    expect(whitelistCallsFor(wrong)).toBe(0);
    expect(
      await db()
        .select()
        .from(walletWithdrawalAddress)
        .where(eq(walletWithdrawalAddress.userId, userId)),
    ).toEqual([]);
    expect((await saveAddress(client, currency, evmAddress())).status).toBe(200);
  });

  it('refuses an amount or a fee finer than the pair and leaves the balance alone', async () => {
    const { currency } = await describedAsset();
    const player = await fundedPlayer(currency);
    const balance = await balanceOf(e2e, player.userId, currency);

    expect((await withdraw(player, { amount: '10.1234567' })).status).toBe(400);
    expect((await updateAsset(currency, { withdrawalFee: '0.0000001' })).status).toBe(200);
    expect((await withdraw(player, { amount: '10' })).status).toBe(400);

    expect(await balanceOf(e2e, player.userId, currency)).toBe(balance);
    expect(await withdrawalsIn(currency)).toEqual([]);

    expect((await updateAsset(currency, { withdrawalFee: '0' })).status).toBe(200);
    expect((await withdraw(player, { amount: '10.123456' })).status).toBe(200);
  });

  it('refuses an amount the pair stopped paying out while the withdrawal was being checked', async () => {
    const { currency } = await describedAsset();
    const player = await fundedPlayer(currency);
    const balance = await balanceOf(e2e, player.userId, currency);

    const { settled, pending } = await db().transaction(async (txn) => {
      await txn.update(walletAsset).set({ decimals: 2 }).where(eq(walletAsset.currency, currency));
      const request = withdraw(player, { amount: '10.123456' });
      return {
        settled: await settlesBeforeLockWait(request, 'from "wallet_asset"'),
        pending: { request },
      };
    });

    expect(settled).toBe(false);
    expect((await pending.request).status).toBe(400);
    expect(await balanceOf(e2e, player.userId, currency)).toBe(balance);
    expect(await withdrawalsIn(currency)).toEqual([]);
  });

  it('refuses a withdrawal without a network when its first pair appears during the check', async () => {
    const { currency } = await describedAsset();
    const player = await fundedPlayer(currency);
    const balance = await balanceOf(e2e, player.userId, currency);
    const [pair] = await db()
      .delete(walletAsset)
      .where(eq(walletAsset.currency, currency))
      .returning();
    if (!pair) {
      throw new Error('the pair was not created');
    }

    const { settled, pending } = await db().transaction(async (txn) => {
      await txn.select().from(wallet).where(eq(wallet.userId, player.userId)).for('update');
      const request = withdraw(player, {
        amount: '10',
        network: undefined,
        destinationAddress: undefined,
      });
      const early = await settlesBeforeLockWait(request, 'from "wallet"');
      await db()
        .insert(walletAsset)
        .values({ ...pair, withdrawalFee: '1' });
      return { settled: early, pending: { request } };
    });

    expect(settled).toBe(false);
    expect((await pending.request).status).toBe(400);
    expect(await balanceOf(e2e, player.userId, currency)).toBe(balance);
    expect(await withdrawalsIn(currency)).toEqual([]);
  });

  it('creates no pair between the check and the debit of a withdrawal on its network', async () => {
    const { currency } = await describedAsset();
    const player = await fundedPlayer(currency);
    await removePair(currency);
    const coarser = newProviderAsset(currency, { decimals: 0 });

    const { settled, pending } = await db().transaction(async (txn) => {
      await txn
        .select()
        .from(walletBalance)
        .where(eq(walletBalance.currency, currency))
        .for('update');
      const request = withdraw(player, { amount: '10.12' });
      const debited = await settlesBeforeLockWait(request, 'update "wallet_balance"');
      const creation = createAsset(currency, coarser.providerAssetId);
      const created = await settlesBeforeLockWait(creation, 'pg_advisory_xact_lock');
      return { settled: { debited, created }, pending: { request, creation } };
    });

    expect(settled).toEqual({ debited: false, created: false });
    expect((await pending.request).status).toBe(200);
    expect(await pending.creation).toMatchObject({
      status: 409,
      body: { data: { code: 'WALLET_ASSET_TRANSACTION_IN_FLIGHT' } },
    });
    expect(await rowOf(currency)).toBeUndefined();
  });

  it('describes no new pair while a withdrawal on its network is in flight', async () => {
    const { currency, providerAssetId } = await describedAsset();
    const player = await fundedPlayer(currency);
    await removePair(currency);
    expect((await withdraw(player, { amount: '10.12' })).status).toBe(200);
    await setWithdrawalStatus(currency, 'pending');

    expect(await createAsset(currency, providerAssetId)).toMatchObject({
      status: 409,
      body: { data: { code: 'WALLET_ASSET_TRANSACTION_IN_FLIGHT' } },
    });
    expect(await rowOf(currency)).toBeUndefined();
    await plainAsset(currency);
    await removePair(currency);

    await setWithdrawalStatus(currency, 'completed');
    expect((await createAsset(currency, providerAssetId)).status).toBe(200);
  });

  it('keeps the provider asset while a withdrawal is in flight and still takes other edits', async () => {
    const { currency, providerAssetId } = await describedAsset();
    const player = await fundedPlayer(currency);
    expect((await withdraw(player, { amount: '10.123456' })).status).toBe(200);
    await setWithdrawalStatus(currency, 'pending');
    const coarser = newProviderAsset(currency, { decimals: 2 });

    const refused = await updateAsset(currency, { providerAssetId: coarser.providerAssetId });

    expect(refused).toMatchObject({
      status: 409,
      body: { data: { code: 'WALLET_ASSET_TRANSACTION_IN_FLIGHT' } },
    });
    expect(await rowOf(currency)).toMatchObject({ providerAssetId, decimals: 6 });
    expect((await updateAsset(currency, { providerAssetId, minWithdrawal: '2' })).status).toBe(200);

    await setWithdrawalStatus(currency, 'completed');
    expect((await updateAsset(currency, { providerAssetId: coarser.providerAssetId })).status).toBe(
      200,
    );
    expect(await rowOf(currency)).toMatchObject({ decimals: 2 });
  });

  it('refuses to pay an address saved before the pair had a format', async () => {
    const { currency } = await describedAsset();
    const player = await fundedPlayer(currency);
    const destinationAddress = `dest-${randomUUID()}`;
    await db()
      .update(walletWithdrawalAddress)
      .set({ address: destinationAddress })
      .where(eq(walletWithdrawalAddress.userId, player.userId));

    const res = await withdraw({ ...player, destinationAddress }, { amount: '10' });

    expect(res).toMatchObject({
      status: 400,
      body: { data: { reason: 'withdrawal_address_invalid' } },
    });
    expect(await withdrawalsIn(currency)).toEqual([]);
  });
});

describe('a pair nobody described', () => {
  it('keeps the adapter check, the adapter precision and the length-only address rule', async () => {
    const unsupported = newCurrency();
    const refused = await createAsset(unsupported, 'any', {
      network: PLAIN_UNSUPPORTED_NETWORK,
      providerName: PLAIN_PROVIDER,
    });
    expect(refused.status).toBe(409);
    expect(await rowOf(unsupported)).toBeUndefined();

    const { currency, created } = await plainAsset();
    expect(created).toMatchObject(UNDESCRIBED);
    const player = await fundedPlayer(currency);
    expect((await saveAddress(player.client, currency, `free-${randomUUID()}`)).status).toBe(200);
    expect((await withdraw(player, { amount: '10.123' })).status).toBe(400);
    expect((await withdraw(player, { amount: '10.12' })).status).toBe(200);
  });

  it('drops values that described the old asset when its adapter cannot describe the new one', async () => {
    const { currency } = await plainAsset();
    await db()
      .update(walletAsset)
      .set({ decimals: 18, addressFormat: 'evm', networkLabel: 'Kept', nativeCurrency: 'NVL' })
      .where(eq(walletAsset.currency, currency));

    expect((await updateAsset(currency, { providerAssetId: 'replacement' })).status).toBe(200);

    expect(await rowOf(currency)).toMatchObject({ ...UNDESCRIBED, networkLabel: 'Kept' });
  });
});
