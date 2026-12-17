import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GlobalKycConfigSchema } from '@openora/core/compliance/contract';
import { readJson, type TestClient } from '../index.js';
import {
  bootWalletE2e,
  closeWalletE2e,
  newDepositScenario,
  newFundedPlayer,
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

async function availability(client: TestClient): Promise<{ status: string }> {
  const res = await client.get('/wallet/withdrawal-availability');
  expect(res.status).toBe(200);
  return readJson(res);
}

describe('the withdrawal availability for a player who has not passed KYC', () => {
  it('asks for verification once deposits pass the threshold and opens after approval', async () => {
    await setGlobalKyc(true);
    const player = await newFundedPlayer(e2e, '100');

    expect(await availability(player.client)).toEqual({ status: 'verification_required' });

    const approve = await e2e.admin.post(`/compliance/players/${player.userId}/kyc/override`, {
      userId: player.userId,
      tier: 'basic',
      status: 'approved',
      reason: 'e2e approval',
    });
    expect(approve.status).toBe(200);
    expect(await availability(player.client)).toEqual({ status: 'open' });
  });

  it('stays open while deposits are under the threshold', async () => {
    await setGlobalKyc(true);
    const player = await newFundedPlayer(e2e, '10');

    expect(await availability(player.client)).toEqual({ status: 'open' });
  });

  it('stays open for a player with no deposits', async () => {
    await setGlobalKyc(true);
    const player = await newDepositScenario(e2e);

    expect(await availability(player.client)).toEqual({ status: 'open' });
  });

  it('is open for everyone once global KYC is off', async () => {
    await setGlobalKyc(true);
    const player = await newFundedPlayer(e2e, '100');
    expect(await availability(player.client)).toEqual({ status: 'verification_required' });

    await setGlobalKyc(false);

    expect(await availability(player.client)).toEqual({ status: 'open' });
  });
});
