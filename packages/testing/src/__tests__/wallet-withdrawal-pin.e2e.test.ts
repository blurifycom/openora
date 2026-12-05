import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TestClient } from '../index.js';
import {
  balanceOf,
  bootWalletE2e,
  closeWalletE2e,
  newFundedPlayer,
  postWithdrawal,
  withdrawalRowsOf,
  type WalletE2e,
} from './support/wallet.js';

let e2e: WalletE2e;

beforeAll(async () => {
  e2e = await bootWalletE2e();
}, 60_000);

afterAll(() => closeWalletE2e(e2e));

const PASSWORD = 'password1234';
const amountOf = (value: string) => `${value}.000000000000000000`;

const setPin = (client: TestClient, pin: string) =>
  client.post('/identity/security/withdrawal-pin', {
    pin,
    confirmPin: pin,
    currentPassword: PASSWORD,
  });

async function pinPlayer(pin = '1234') {
  const player = await newFundedPlayer(e2e);
  const set = await setPin(player.client, pin);
  expect(set.status).toBe(200);
  return player;
}

describe('withdrawal PIN', () => {
  it('five wrong PINs lock withdrawals and the right PIN stays locked out', async () => {
    const player = await pinPlayer();
    const withdraw = (withdrawalPin?: string) =>
      postWithdrawal(player.client, player, {
        amount: '10',
        ...(withdrawalPin === undefined ? {} : { withdrawalPin }),
      });

    const missing = await withdraw();
    expect(missing.body).toEqual(
      expect.objectContaining({
        data: expect.objectContaining({ reason: 'withdrawal_pin_required' }),
      }),
    );
    for (const attemptsLeft of [4, 3, 2, 1]) {
      const wrong = await withdraw('1111');
      expect(wrong.status).toBe(409);
      expect(wrong.body).toEqual(
        expect.objectContaining({
          data: expect.objectContaining({ reason: 'withdrawal_pin_incorrect', attemptsLeft }),
        }),
      );
    }
    const fifth = await withdraw('1111');
    const rightWhileLocked = await withdraw('1234');

    for (const locked of [fifth, rightWhileLocked]) {
      expect(locked.status).toBe(409);
      expect(locked.body).toEqual(
        expect.objectContaining({
          data: expect.objectContaining({ reason: 'withdrawal_pin_locked' }),
        }),
      );
    }
    expect(await withdrawalRowsOf(player.client)).toEqual([]);
    expect(await balanceOf(e2e, player.userId, player.currency)).toBe(amountOf('100'));
  });

  it('another player or an anonymous caller can neither read nor reset the PIN', async () => {
    const owner = await pinPlayer();
    const other = await newFundedPlayer(e2e);

    const anonymous = await e2e.app.app.request('/identity/security/withdrawal-pin', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pin: '9999', confirmPin: '9999', currentPassword: PASSWORD }),
    });
    const otherSecurity = await other.client.get('/identity/security/me');
    const otherSet = await setPin(other.client, '9999');
    const otherCleared = await other.client.request('/identity/security/withdrawal-pin', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ currentPassword: PASSWORD }),
    });

    expect(anonymous.status).toBe(401);
    expect(otherSecurity.status).toBe(200);
    expect(await otherSecurity.json()).toEqual(
      expect.objectContaining({ withdrawalPinSet: false }),
    );
    expect(otherSet.status).toBe(200);
    expect(otherCleared.status).toBe(200);
    const ownerSecurity = await owner.client.get('/identity/security/me');
    expect(ownerSecurity.status).toBe(200);
    const ownerSecurityText = await ownerSecurity.text();
    expect(ownerSecurityText).not.toMatch(/withdrawalPinHash/);
    expect(JSON.parse(ownerSecurityText)).toEqual(
      expect.objectContaining({ withdrawalPinSet: true }),
    );

    const otherPin = await postWithdrawal(owner.client, owner, {
      amount: '10',
      withdrawalPin: '9999',
    });
    const withoutPin = await postWithdrawal(owner.client, owner, { amount: '10' });
    const rightPin = await postWithdrawal(owner.client, owner, {
      amount: '10',
      withdrawalPin: '1234',
    });

    expect(otherPin.status).toBe(409);
    expect(otherPin.body).toEqual(
      expect.objectContaining({
        data: expect.objectContaining({ reason: 'withdrawal_pin_incorrect' }),
      }),
    );
    expect(withoutPin.body).toEqual(
      expect.objectContaining({
        data: expect.objectContaining({ reason: 'withdrawal_pin_required' }),
      }),
    );
    expect(rightPin.status).toBe(200);
    expect(await balanceOf(e2e, owner.userId, owner.currency)).toBe(amountOf('90'));
  });
});
