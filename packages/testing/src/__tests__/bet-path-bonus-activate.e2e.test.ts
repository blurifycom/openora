import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BONUS_GRANTS } from '@openora/core/contracts';
import { DRIZZLE } from '@openora/core/server';
import { readJson, registerEligiblePlayer } from '../index.js';
import { bootWalletE2e, closeWalletE2e, type WalletE2e } from './support/wallet.js';

let e2e: WalletE2e;

beforeAll(async () => {
  e2e = await bootWalletE2e([
    {
      id: 'testing-bonus-single-slot-config',
      path: fileURLToPath(new URL('../test-bonus-single-slot-config-plugin.ts', import.meta.url)),
    },
  ]);
}, 120_000);

afterAll(() => closeWalletE2e(e2e));

async function ok(res: Response) {
  expect(res.status, await res.clone().text()).toBe(200);
  return readJson(res);
}

describe('bonus activation', () => {
  it('refuses activating a pending grant while another holds the slot and activates it afterwards', async () => {
    const scenario = await registerEligiblePlayer(e2e, 'bp-activate');
    for (let count = 0; count < 2; count += 1) {
      const outcome = await e2e.app.container.get(DRIZZLE).db.transaction((tx) =>
        e2e.app.container.get(BONUS_GRANTS).grant(tx, {
          userId: scenario.userId,
          currency: 'USD',
          amount: '10',
          source: 'deposit',
          sourceRef: randomUUID(),
          actor: { type: 'system' },
          terms: { wageringMultiplier: '2', expiryDays: 7 },
        }),
      );
      expect(outcome.ok).toBe(true);
    }
    const grants = async () =>
      (await ok(await scenario.client.get('/promo/grants?page=1&limit=10'))).items as {
        id: string;
        status: string;
      }[];
    const before = await grants();
    expect(before.map((grant) => grant.status).sort()).toEqual(['active', 'pending']);
    const active = before.find((grant) => grant.status === 'active')!;
    const pending = before.find((grant) => grant.status === 'pending')!;
    const activate = () => scenario.client.post(`/promo/grants/${pending.id}/activate`);

    expect((await activate()).status).toBe(409);
    await ok(
      await e2e.admin.post(`/backoffice/promo/grants/${active.id}/forfeit`, {
        note: 'terms were breached by the player',
      }),
    );
    const statusOfPending = async () =>
      (await grants()).find((grant) => grant.id === pending.id)!.status;
    if ((await statusOfPending()) === 'pending') {
      await ok(await activate());
    }
    expect(await statusOfPending()).toBe('active');
  });
});
