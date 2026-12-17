import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { moneyEquals } from '@openora/core/server';
import { GlobalKycConfigSchema } from '@openora/core/compliance/contract';
import {
  balanceOf,
  bootWalletE2e,
  closeWalletE2e,
  deliverWebhook,
  newFundedPlayer,
  postWithdrawal,
  type WalletE2e,
} from './support/wallet.js';

let e2e: WalletE2e;

beforeAll(async () => {
  e2e = await bootWalletE2e([
    {
      id: 'testing-kyc-withdrawal-gate-config',
      path: fileURLToPath(new URL('../test-kyc-withdrawal-gate-config-plugin.ts', import.meta.url)),
    },
  ]);
}, 120_000);

afterAll(() => closeWalletE2e(e2e));

async function setGlobalKyc(enabled: boolean) {
  const current = GlobalKycConfigSchema.parse(
    await (await e2e.admin.get('/compliance/global-kyc')).json(),
  );
  const res = await e2e.admin.put('/compliance/global-kyc', {
    enabled,
    cumulativeDepositThreshold: '50',
    confirm: true,
    expectedUpdatedAt: current.updatedAt,
  });
  expect(res.status, await res.clone().text()).toBe(200);
}

describe('the global KYC switch', () => {
  it('gates withdrawals while on and lets an unverified player withdraw and deposit once off', async () => {
    const player = await newFundedPlayer(e2e, '100');

    expect(await (await player.client.get('/compliance/kyc/me')).json()).toMatchObject({
      basic: { current: null },
    });

    await setGlobalKyc(true);
    const refused = await postWithdrawal(player.client, player, { amount: '10' });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({
      code: 'CONFLICT',
      message: 'KYC verification required before withdrawal',
    });

    await setGlobalKyc(false);
    const withdrawn = await postWithdrawal(player.client, player, { amount: '10' });
    expect(withdrawn.status, JSON.stringify(withdrawn.body)).toBe(200);

    const topUp = player.deposit({ amount: '20' });
    expect((await deliverWebhook(e2e, topUp)).status).toBe(200);
    expect(moneyEquals(await balanceOf(e2e, player.userId, player.currency), '110')).toBe(true);
  });
});
