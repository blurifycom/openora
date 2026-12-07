import { fileURLToPath } from 'node:url';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { userLimit } from '@openora/core/compliance/schema';
import { DRIZZLE, loadExtensions } from '@openora/core/server';
import { asAdmin, bootE2e, closeE2e, newPlayer, readJson, type E2e } from '../index.js';
import { TEST_UNPRICED_CURRENCY } from '../test-exchange-rate-provider-plugin.js';

let e2e: E2e;

beforeAll(async () => {
  e2e = await bootE2e({
    plugins: [
      ...(await loadExtensions()),
      {
        id: 'testing-exchange-rate-provider',
        path: fileURLToPath(new URL('../test-exchange-rate-provider-plugin.ts', import.meta.url)),
      },
    ],
  });
});

afterAll(async () => {
  await closeE2e(e2e);
});

const limit = (currency: string) => ({
  type: 'wager',
  period: 'weekly',
  amount: '50',
  minutes: null,
  currency,
});

function storedLimits(userId: string) {
  return e2e.app.container
    .get(DRIZZLE)
    .db.select({ currency: userLimit.currency })
    .from(userLimit)
    .where(eq(userLimit.userId, userId));
}

describe('responsible-gambling limit currency', () => {
  it('refuses a player limit in a currency the platform cannot price', async () => {
    const { client, userId } = await newPlayer(e2e.app, 'rg-currency-player');

    const refused = await client.put('/compliance/limits', limit(TEST_UNPRICED_CURRENCY));
    expect(refused.status).toBe(400);
    expect(await readJson(refused)).toMatchObject({ data: { reason: 'currency_not_priceable' } });
    expect(await storedLimits(userId)).toEqual([]);

    expect((await client.put('/compliance/limits', limit('USD'))).status).toBe(200);
    expect(await storedLimits(userId)).toEqual([{ currency: 'USD' }]);
  });

  it('refuses to confirm a raise parked in a currency the platform cannot price', async () => {
    const { client, userId } = await newPlayer(e2e.app, 'rg-currency-pending');
    await client.put('/compliance/limits', limit('USD'));
    const raised = await client.put('/compliance/limits', { ...limit('USD'), amount: '80' });
    const { id } = (await readJson(raised)) as { id: string };
    await e2e.app.container
      .get(DRIZZLE)
      .db.update(userLimit)
      .set({
        pendingCurrency: TEST_UNPRICED_CURRENCY,
        pendingEffectiveAt: sql`now() - interval '1 minute'`,
      })
      .where(eq(userLimit.id, id));

    expect((await client.post(`/compliance/limits/${id}/pending/confirm`)).status).toBe(400);
    expect(await storedLimits(userId)).toEqual([{ currency: 'USD' }]);
  });

  it('lowers a limit already stored in a currency the platform cannot price', async () => {
    const { client, userId } = await newPlayer(e2e.app, 'rg-currency-lower');
    await client.put('/compliance/limits', limit('USD'));
    await e2e.app.container
      .get(DRIZZLE)
      .db.update(userLimit)
      .set({ currency: TEST_UNPRICED_CURRENCY })
      .where(eq(userLimit.userId, userId));

    const put = (amount: string) =>
      client.put('/compliance/limits', { ...limit(TEST_UNPRICED_CURRENCY), amount });
    expect((await put('20')).status).toBe(200);
    expect((await put('90')).status).toBe(400);
  });

  it('refuses an admin limit in a currency the platform cannot price', async () => {
    const { userId } = await newPlayer(e2e.app, 'rg-currency-admin');
    const admin = await asAdmin(e2e.app.app);
    const setLimit = (currency: string) =>
      admin.put(`/compliance/players/${userId}/limits`, {
        ...limit(currency),
        userId,
        reason: 'Review of play limits',
        confirm: true,
      });

    expect((await setLimit(TEST_UNPRICED_CURRENCY)).status).toBe(400);
    expect(await storedLimits(userId)).toEqual([]);

    expect((await setLimit('USD')).status).toBe(200);
    expect(await storedLimits(userId)).toEqual([{ currency: 'USD' }]);
  });
});
