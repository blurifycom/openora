import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as z from 'zod';
import { WithdrawalAddressSchema, WithdrawalQueueItemSchema } from '@openora/core/wallet/contract';
import type { TestClient } from '../index.js';
import {
  balanceOf,
  bootWalletE2e,
  closeWalletE2e,
  deliverWebhook,
  newDepositScenario,
  newFundedPlayer,
  postWithdrawal,
  requestWithdrawalId,
  type WalletE2e,
} from './support/wallet.js';

let e2e: WalletE2e;

beforeAll(async () => {
  e2e = await bootWalletE2e();
}, 60_000);

afterAll(() => closeWalletE2e(e2e));

const HOUR_MS = 60 * 60 * 1000;
const amountOf = (value: string) => `${value}.000000000000000000`;
const QueuePageSchema = z.object({ items: z.array(WithdrawalQueueItemSchema) });

async function depositedPlayer() {
  const player = await newDepositScenario(e2e);
  const funded = await deliverWebhook(e2e, player.deposit({ amount: '100' }));
  expect(funded.status).toBe(200);
  return player;
}

async function addressesOf(client: TestClient) {
  const res = await client.get('/wallet/withdrawal-addresses');
  expect(res.status).toBe(200);
  return z.array(WithdrawalAddressSchema).parse(await res.json());
}

async function savedAddressId(client: TestClient, address: string) {
  const saved = (await addressesOf(client)).find((entry) => entry.address === address);
  if (!saved) {
    throw new Error(`address ${address} is not in the address book`);
  }
  return saved.id;
}

async function queueItemOf(currency: string, transactionId: string) {
  const res = await e2e.admin.get(`/wallet/withdrawals?currency=${currency}`);
  expect(res.status).toBe(200);
  return QueuePageSchema.parse(await res.json()).items.find(
    (item) => item.transactionId === transactionId,
  );
}

const removeAddress = async (client: TestClient, id: string) => {
  const res = await client.del(`/wallet/withdrawal-addresses/${id}`);
  return { status: res.status, body: (await res.json()) as unknown };
};

describe('withdrawal address book', () => {
  it('a saved address is listed for its owner and refused for payouts for 24 hours', async () => {
    const player = await depositedPlayer();
    const address = `dest-${randomUUID()}`;

    const saved = await player.client.post('/wallet/withdrawal-addresses', {
      label: 'e2e payout',
      currency: player.currency,
      network: 'TESTCHAIN',
      address,
      currentPassword: 'password1234',
    });

    expect(saved.status).toBe(200);
    const entry = WithdrawalAddressSchema.parse(await saved.json());
    const waitMs = Date.parse(entry.usableFrom) - Date.now();
    expect(waitMs).toBeGreaterThan(23 * HOUR_MS);
    expect(waitMs).toBeLessThanOrEqual(24 * HOUR_MS);
    expect(await addressesOf(player.client)).toEqual([
      expect.objectContaining({
        id: entry.id,
        address,
        network: 'TESTCHAIN',
        usableFrom: entry.usableFrom,
      }),
    ]);

    const early = await postWithdrawal(player.client, player, {
      amount: '10',
      destinationAddress: address,
    });

    expect(early.status).toBe(409);
    expect(early.body).toEqual(
      expect.objectContaining({
        data: { reason: 'withdrawal_address_cooling_down', usableFrom: entry.usableFrom },
      }),
    );
    expect(await balanceOf(e2e, player.userId, player.currency)).toBe(amountOf('100'));
  });

  it('another player can neither delete nor pay out to an address that is not theirs', async () => {
    const owner = await newFundedPlayer(e2e);
    const thief = await depositedPlayer();
    const id = await savedAddressId(owner.client, owner.destinationAddress);

    const removal = await removeAddress(thief.client, id);
    const stolen = await postWithdrawal(thief.client, thief, {
      amount: '10',
      destinationAddress: owner.destinationAddress,
    });

    expect(removal).toEqual({ status: 200, body: false });
    expect(await addressesOf(owner.client)).toEqual([expect.objectContaining({ id })]);
    expect(stolen.status).toBe(409);
    expect(stolen.body).toEqual(
      expect.objectContaining({ data: { reason: 'withdrawal_address_not_saved' } }),
    );
    expect(await balanceOf(e2e, thief.userId, thief.currency)).toBe(amountOf('100'));
    expect(await addressesOf(thief.client)).toEqual([]);
  });

  it('deleting an address keeps the pending withdrawal and its history', async () => {
    const player = await newFundedPlayer(e2e);
    const id = await savedAddressId(player.client, player.destinationAddress);
    const transactionId = await requestWithdrawalId(player.client, player, { amount: '10' });
    expect(await queueItemOf(player.currency, transactionId)).toEqual(
      expect.objectContaining({ destinationAddress: player.destinationAddress }),
    );

    const removal = await removeAddress(player.client, id);

    expect(removal).toEqual({ status: 200, body: true });
    expect(await addressesOf(player.client)).toEqual([]);
    expect(await queueItemOf(player.currency, transactionId)).toEqual(
      expect.objectContaining({
        destinationAddress: player.destinationAddress,
        status: 'pending',
      }),
    );
    const history = await player.client.get('/wallet/transactions');
    expect(history.status).toBe(200);
    expect(await history.json()).toEqual(
      expect.objectContaining({
        items: expect.arrayContaining([expect.objectContaining({ id: transactionId })]),
      }),
    );
  });
});
