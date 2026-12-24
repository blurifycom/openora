import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import * as z from 'zod';
import { DRIZZLE } from '@openora/core/server';
import { exchangeRateQuote } from '@openora/core/fx/schema/exchange-rate';
import { backfillPlayEligibility } from '@openora/core/pam/identity/seed';
import { user } from '@openora/core/pam/schema/identity';
import {
  OnRampCheckoutSchema,
  OnRampOrderSchema,
  OnRampOptionsSchema,
  SwapQuoteSchema,
  SwapResultSchema,
  TurnoverEntriesPageSchema,
} from '@openora/core/wallet/contract';
import { TurnoverSummarySchema } from '@openora/core/contracts';
import {
  wallet,
  walletOnRampOrder,
  walletReconciliationFinding,
  walletTransaction,
} from '@openora/core/wallet/schema';
import { ledgerPlayEligibilityProjection } from '@openora/core/wallet/seed';
import { readJson, registerAndMaterializePlayer } from '../index.js';
import { blockTestAddressAfterAsks, unblockTestAddress } from '../test-address-blocklist-plugin.js';
import { signTestOnRampWebhook, TEST_ON_RAMP_SIGNATURE_HEADER } from '../test-on-ramp-plugin.js';
import {
  balanceOf,
  bootWalletE2e,
  closeWalletE2e,
  deliverWebhook,
  newDepositScenario,
  parseFinding,
  requestDepositAddress,
  resolveFinding,
  startWalletJobRun,
  waitForWalletJobRun,
  walletFindingsOfRun,
  type DepositScenario,
  type WalletE2e,
} from './support/wallet.js';
import {
  SWAP_VENDOR_RATE,
  SWAP_VENDOR_ASYNC_AMOUNT,
  SWAP_VENDOR_ONE_PER_DAY_AMOUNT,
  SWAP_VENDOR_REJECTED_AMOUNT,
  SWAP_VENDOR_SIGNATURE_HEADER,
  SWAP_VENDOR_UNSUPPORTED_CURRENCY,
  signSwapWebhook,
} from './support/test-swap-vendor-plugin.js';

const plugin = (id: string, file: string) => ({
  id,
  path: fileURLToPath(new URL(file, import.meta.url)),
});

let e2e: WalletE2e;
let bare: WalletE2e;

const GEO_BLOCKED_IP = '203.0.113.30';
const GEO_BLOCKED_COUNTRY = 'TR';
const LISTED_AFTER_ADMISSION_IP = '203.0.113.10';
const ON_RAMP_CURRENCY = 'USDT';
const ON_RAMP_NETWORK = 'TRC20';

beforeAll(async () => {
  e2e = await bootWalletE2e([
    plugin('testing-swap-vendor', './support/test-swap-vendor-plugin.ts'),
    plugin('testing-on-ramp', '../test-on-ramp-plugin.ts'),
    plugin('testing-geo-ip', '../test-geo-ip-plugin.ts'),
    plugin('testing-address-blocklist', '../test-address-blocklist-plugin.ts'),
    plugin('testing-turnover-config', '../test-turnover-config-plugin.ts'),
  ]);
  bare = await bootWalletE2e();
  const created = await e2e.admin.post('/wallet/admin/assets', {
    currency: ON_RAMP_CURRENCY,
    network: ON_RAMP_NETWORK,
    minDeposit: '1',
    providerAssetId: `${ON_RAMP_CURRENCY}-${ON_RAMP_NETWORK}`,
    minWithdrawal: '1',
    withdrawalFee: '0',
  });
  if (created.status !== 200 && created.status !== 409) {
    throw new Error(`on-ramp asset failed (${created.status}): ${await created.text()}`);
  }
  await e2e.app.container.get(DRIZZLE).db.insert(exchangeRateQuote).values({
    baseCurrency: ON_RAMP_CURRENCY,
    quoteCurrency: 'USD',
    rate: '1',
    providerAsOf: new Date(),
  });
}, 120_000);

afterAll(async () => {
  await closeWalletE2e(e2e);
  await closeWalletE2e(bare);
});

const money = (whole: string) => `${whole}.000000000000000000`;

const db = () => e2e.app.container.get(DRIZZLE).db;

const fundedScenario = async (amount = '10') => {
  const scenario = await newDepositScenario(e2e, { minDeposit: '1' });
  const res = await deliverWebhook(e2e, scenario.deposit({ amount }));
  expect(res.status).toBe(200);
  await expect
    .poll(() => balanceOf(e2e, scenario.userId, scenario.currency), { timeout: 15_000 })
    .toBe(money(amount));
  return scenario;
};

const targetCurrency = async () => (await newDepositScenario(e2e, { minDeposit: '1' })).currency;

const swapBody = (from: DepositScenario, toCurrency: string, fromAmount: string) => ({
  fromCurrency: from.currency,
  toCurrency,
  fromAmount,
  idempotencyKey: randomUUID(),
});

const swapLegs = async (userId: string, currency: string) => {
  const [owned] = await db()
    .select({ id: wallet.id })
    .from(wallet)
    .where(eq(wallet.userId, userId));
  return db()
    .select()
    .from(walletTransaction)
    .where(
      and(
        eq(walletTransaction.walletId, owned?.id ?? ''),
        eq(walletTransaction.currency, currency),
      ),
    );
};

describe('player swap', () => {
  it('a player requesting a swap quote gets the rate and amounts for a supported pair', async () => {
    const from = await fundedScenario();
    const to = await targetCurrency();

    const res = await from.client.post('/wallet/swap/quote', {
      fromCurrency: from.currency,
      toCurrency: to,
      fromAmount: '4',
    });

    expect(res.status).toBe(200);
    expect(SwapQuoteSchema.parse(await res.json())).toMatchObject({
      fromCurrency: from.currency,
      toCurrency: to,
      fromAmount: '4',
      toAmount: money('8'),
      rate: SWAP_VENDOR_RATE,
    });
  });

  it('a player executing a swap moves both balances with one ledger row per leg and applies once on a repeated request', async () => {
    const from = await fundedScenario();
    const to = await targetCurrency();
    const body = swapBody(from, to, '4');

    const first = await from.client.post('/wallet/swap', body);
    expect(first.status).toBe(200);
    const result = SwapResultSchema.parse(await first.json());
    expect(result).toMatchObject({ status: 'completed', toAmount: money('8') });

    const again = await from.client.post('/wallet/swap', body);
    expect(again.status).toBe(200);
    expect(SwapResultSchema.parse(await again.json()).transactionId).toBe(result.transactionId);

    expect(await balanceOf(e2e, from.userId, from.currency)).toBe(money('6'));
    expect(await balanceOf(e2e, from.userId, to)).toBe(money('8'));
    const outLegs = (await swapLegs(from.userId, from.currency)).filter(
      (row) => row.type === 'swap_out',
    );
    const inLegs = (await swapLegs(from.userId, to)).filter((row) => row.type === 'swap_in');
    expect(outLegs).toHaveLength(1);
    expect(inLegs).toHaveLength(1);
    expect(outLegs[0]).toMatchObject({ amount: money('4'), status: 'completed' });
    expect(inLegs[0]).toMatchObject({ amount: money('8') });
  });

  it('a swap for an unsupported pair is refused and balances are unchanged', async () => {
    const from = await fundedScenario();

    const sameCurrency = await from.client.post('/wallet/swap', swapBody(from, from.currency, '4'));
    const vendorRefuses = await from.client.post(
      '/wallet/swap',
      swapBody(from, SWAP_VENDOR_UNSUPPORTED_CURRENCY, '4'),
    );

    expect(sameCurrency.status).toBe(409);
    expect(vendorRefuses.status).toBe(409);
    expect(await balanceOf(e2e, from.userId, from.currency)).toBe(money('10'));
    expect(await swapLegs(from.userId, from.currency)).toHaveLength(1);
  });

  it('a swap larger than the balance is refused and balances are unchanged', async () => {
    const from = await fundedScenario();
    const to = await targetCurrency();

    const res = await from.client.post('/wallet/swap', swapBody(from, to, '10.5'));

    expect(res.status).toBe(400);
    expect(await balanceOf(e2e, from.userId, from.currency)).toBe(money('10'));
    expect(await balanceOf(e2e, from.userId, to)).toBe('0');
    expect((await swapLegs(from.userId, from.currency)).map((row) => row.type)).toEqual([
      'deposit',
    ]);
  });

  it('a swap when no swap desk is available is refused as unavailable', async () => {
    const from = await newDepositScenario(bare, { minDeposit: '1' });
    const to = await newDepositScenario(bare, { minDeposit: '1' });

    const quote = await from.client.post('/wallet/swap/quote', {
      fromCurrency: from.currency,
      toCurrency: to.currency,
      fromAmount: '1',
    });
    const execute = await from.client.post('/wallet/swap', swapBody(from, to.currency, '1'));

    expect(quote.status).toBe(409);
    expect(execute.status).toBe(409);
  });

  it('a swap webhook with an invalid signature is rejected and changes nothing', async () => {
    const from = await fundedScenario('5');
    const to = await targetCurrency();
    const started = await from.client.post('/wallet/swap', swapBody(from, to, '3'));
    expect(started.status).toBe(200);
    const pending = SwapResultSchema.parse(await started.json());
    expect(pending).toMatchObject({ status: 'processing', toAmount: null });
    const rawBody = JSON.stringify({
      kind: 'swap',
      externalId: pending.transactionId,
      status: 'completed',
      toAmount: '6',
    });
    const post = (signature: string) =>
      e2e.app.app.request('/wallet/swap/webhook', {
        method: 'POST',
        headers: { 'content-type': 'application/json', [SWAP_VENDOR_SIGNATURE_HEADER]: signature },
        body: rawBody,
      });

    const forged = await post('0'.repeat(64));
    const unsigned = await e2e.app.app.request('/wallet/swap/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: rawBody,
    });

    expect(forged.status).toBe(401);
    expect(unsigned.status).toBe(401);
    expect(await balanceOf(e2e, from.userId, to)).toBe('0');
    expect(await balanceOf(e2e, from.userId, from.currency)).toBe(money('2'));
    const [outLeg] = await db()
      .select()
      .from(walletTransaction)
      .where(eq(walletTransaction.id, pending.transactionId));
    expect(outLeg?.status).toBe('processing');

    const genuine = await post(signSwapWebhook(rawBody));
    expect(genuine.status).toBe(200);
    await expect.poll(() => balanceOf(e2e, from.userId, to), { timeout: 15_000 }).toBe(money('6'));
  });

  it('a swap rejected by the vendor returns the held amount with a linked credit', async () => {
    const from = await fundedScenario('10');
    const to = await targetCurrency();
    const response = await from.client.post(
      '/wallet/swap',
      swapBody(from, to, SWAP_VENDOR_REJECTED_AMOUNT),
    );
    expect(response.status).toBe(200);
    const result = SwapResultSchema.parse(await response.json());
    expect(result).toMatchObject({ status: 'failed', toAmount: null });
    const rows = await swapLegs(from.userId, from.currency);
    expect(rows.filter((row) => row.type === 'hold_refund')).toEqual([
      expect.objectContaining({
        amount: money(SWAP_VENDOR_REJECTED_AMOUNT),
        reversedTransactionId: result.transactionId,
      }),
    ]);
    expect(await balanceOf(e2e, from.userId, from.currency)).toBe(money('10'));
    expect(await balanceOf(e2e, from.userId, to)).toBe('0');
  });

  it('concurrent swaps past the daily limit fill exactly one and refund the rest with linked credits', async () => {
    const from = await fundedScenario('20');
    const to = await targetCurrency();
    const concurrent = 8;

    const responses = await Promise.all(
      Array.from({ length: concurrent }, () =>
        from.client.post('/wallet/swap', swapBody(from, to, SWAP_VENDOR_ONE_PER_DAY_AMOUNT)),
      ),
    );

    expect(responses.map((response) => response.status).sort()).toEqual([
      200,
      ...Array.from({ length: concurrent - 1 }, () => 400),
    ]);
    const refusals = await Promise.all(
      responses.filter((response) => response.status === 400).map((response) => response.json()),
    );
    expect(refusals).toEqual(
      refusals.map(() => expect.objectContaining({ data: { reason: 'over_daily_limit' } })),
    );
    expect(await balanceOf(e2e, from.userId, from.currency)).toBe(money('18'));
    expect(await balanceOf(e2e, from.userId, to)).toBe(money('4'));
    const rows = await swapLegs(from.userId, from.currency);
    const swapOuts = rows.filter((row) => row.type === 'swap_out');
    expect(swapOuts.map((row) => row.status).sort()).toEqual([
      'completed',
      ...Array.from({ length: concurrent - 1 }, () => 'failed'),
    ]);
    const refunded = rows
      .filter((row) => row.type === 'hold_refund')
      .map((row) => row.reversedTransactionId)
      .sort();
    expect(refunded).toEqual(
      swapOuts
        .filter((row) => row.status === 'failed')
        .map((row) => row.id)
        .sort(),
    );
  });

  it('staff cannot credit a swap the desk filled after its refund, only dismiss it', async () => {
    const from = await fundedScenario('5');
    const to = await targetCurrency();
    const started = await from.client.post(
      '/wallet/swap',
      swapBody(from, to, SWAP_VENDOR_ASYNC_AMOUNT),
    );
    const pending = SwapResultSchema.parse(await started.json());
    expect(pending.status).toBe('processing');
    for (const update of [{ status: 'failed' }, { status: 'completed', toAmount: '6' }]) {
      const body = JSON.stringify({
        kind: 'swap',
        externalId: pending.transactionId,
        ...update,
      });
      const res = await e2e.app.app.request('/wallet/swap/webhook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [SWAP_VENDOR_SIGNATURE_HEADER]: signSwapWebhook(body),
        },
        body,
      });
      expect(res.status).toBe(200);
    }
    const [finding] = await db()
      .select()
      .from(walletReconciliationFinding)
      .where(
        and(
          eq(walletReconciliationFinding.externalId, pending.transactionId),
          eq(walletReconciliationFinding.kind, 'status_mismatch'),
        ),
      );
    if (!finding) {
      throw new Error('the late fill filed no finding');
    }

    const refused = await resolveFinding(e2e.admin, finding.id, { outcome: 'credited' });
    expect(refused).toMatchObject({
      status: 409,
      body: { data: { reason: 'swap_already_refunded' } },
    });
    const byPlayer = await resolveFinding(from.client, finding.id, {
      outcome: 'dismissed',
      note: 'mine',
    });
    expect(byPlayer.status).toBe(403);

    const dismissed = await resolveFinding(e2e.admin, finding.id, {
      outcome: 'dismissed',
      note: 'the desk returned the coins',
    });
    expect(dismissed.status).toBe(200);
    expect(parseFinding(dismissed.body)).toMatchObject({ status: 'resolved' });
    expect(await balanceOf(e2e, from.userId, from.currency)).toBe(money('5'));
    expect(await balanceOf(e2e, from.userId, to)).toBe('0');
  });

  it('a failed swap webhook returns the original currency in one linked credit even when retried', async () => {
    const from = await fundedScenario('5');
    const to = await targetCurrency();
    const started = await from.client.post(
      '/wallet/swap',
      swapBody(from, to, SWAP_VENDOR_ASYNC_AMOUNT),
    );
    expect(started.status).toBe(200);
    const pending = SwapResultSchema.parse(await started.json());
    expect(pending.status).toBe('processing');
    const body = JSON.stringify({
      kind: 'swap',
      externalId: pending.transactionId,
      status: 'failed',
    });
    const notify = () =>
      e2e.app.app.request('/wallet/swap/webhook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [SWAP_VENDOR_SIGNATURE_HEADER]: signSwapWebhook(body),
        },
        body,
      });
    const results = await Promise.all([notify(), notify()]);
    expect(results.map((result) => result.status)).toEqual([200, 200]);

    expect(await balanceOf(e2e, from.userId, from.currency)).toBe(money('5'));
    expect(await balanceOf(e2e, from.userId, to)).toBe('0');
    const rows = await swapLegs(from.userId, from.currency);
    expect(rows.filter((row) => row.type === 'hold_refund')).toEqual([
      expect.objectContaining({
        status: 'completed',
        direction: 'credit',
        amount: money(SWAP_VENDOR_ASYNC_AMOUNT),
        balanceAfter: money('5'),
        reversedTransactionId: pending.transactionId,
      }),
    ]);
    expect(rows.find((row) => row.id === pending.transactionId)?.status).toBe('failed');

    const runId = await startWalletJobRun(e2e, '/wallet/reconciliation/ledger-invariant', {});
    const run = await waitForWalletJobRun(e2e, runId);
    expect(z.object({ pairsChecked: z.number() }).parse(run.summary).pairsChecked).toBeGreaterThan(
      0,
    );
    expect(
      (await walletFindingsOfRun(e2e, runId)).filter((row) => row.currency === from.currency),
    ).toEqual([]);
  });

  it('counts a swapped-in currency at its USD value when swap_in is a credit type, and never refuses the swap', async () => {
    const from = await fundedScenario('10');
    const to = await targetCurrency();
    const summary = async () =>
      TurnoverSummarySchema.parse(await (await from.client.get('/wallet/turnover')).json());

    const deposited = await summary();
    expect(deposited.pendingCount).toBe(0);
    expect(deposited.required).toBe(money('15'));

    const res = await from.client.post('/wallet/swap', swapBody(from, to, '2'));
    expect(res.status).toBe(200);
    expect(SwapResultSchema.parse(await res.json())).toMatchObject({
      status: 'completed',
      toAmount: money('4'),
    });

    const entries = TurnoverEntriesPageSchema.parse(
      await (await from.client.get('/wallet/turnover/entries')).json(),
    ).items.filter(({ source }) => source === 'swap_in');
    expect(entries).toMatchObject([{ currency: to, status: 'counted' }]);
    expect(entries[0]?.amount).toBe(money('4'));
    expect(entries[0]?.required).toBe(money('6'));
    expect((await summary()).required).toBe(money('21'));
    expect(await balanceOf(e2e, from.userId, from.currency)).toBe(money('8'));
    expect(await balanceOf(e2e, from.userId, to)).toBe(money('4'));
  });

  it('an unauthenticated caller requesting a swap is refused with 401', async () => {
    const res = await e2e.app.app.request('/wallet/swap', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fromCurrency: 'AAA',
        toCurrency: 'BBB',
        fromAmount: '1',
        idempotencyKey: randomUUID(),
      }),
    });

    expect(res.status).toBe(401);
  });
});

describe('player on-ramp purchase', () => {
  const quoteBody = {
    fiatCurrency: 'EUR',
    fiatAmount: '100',
    currency: ON_RAMP_CURRENCY,
    network: ON_RAMP_NETWORK,
  };
  const checkoutBody = () => ({ ...quoteBody, idempotencyKey: randomUUID(), acknowledged: true });
  const newPlayer = () =>
    registerAndMaterializePlayer(e2e.app, { email: `on-ramp-${randomUUID()}@e2e.test` });

  it('a player reading on-ramp options and quote gets the available providers and the priced quote', async () => {
    const { client } = await newPlayer();

    const options = await client.get('/wallet/on-ramp/options');
    const quote = await client.post('/wallet/on-ramp/quote', quoteBody);

    expect(options.status).toBe(200);
    expect(OnRampOptionsSchema.parse(await options.json())).toEqual({
      fiats: [{ code: 'EUR', minAmount: '20', maxAmount: '5000' }],
      assets: [{ currency: ON_RAMP_CURRENCY, network: ON_RAMP_NETWORK }],
    });
    expect(quote.status).toBe(200);
    expect(await quote.json()).toEqual([
      expect.objectContaining({
        gatewayId: 'test-gateway',
        fiatAmount: '100',
        cryptoAmount: money('50'),
        rate: '0.5',
      }),
    ]);
  });

  it('a player starting an on-ramp checkout gets an order they can read back', async () => {
    const { client } = await newPlayer();
    const body = checkoutBody();

    const res = await client.post('/wallet/on-ramp/checkout', body);
    expect(res.status).toBe(200);
    const checkout = OnRampCheckoutSchema.parse(await res.json());
    const replay = await client.post('/wallet/on-ramp/checkout', body);
    const order = await client.get(`/wallet/on-ramp/orders/${checkout.purchaseId}`);

    expect(OnRampCheckoutSchema.parse(await replay.json())).toEqual(checkout);
    expect(order.status).toBe(200);
    expect(OnRampOrderSchema.parse(await order.json())).toEqual({
      purchaseId: checkout.purchaseId,
      status: 'pending',
      fiatAmount: money('100'),
      fiatCurrency: 'EUR',
      currency: ON_RAMP_CURRENCY,
      network: ON_RAMP_NETWORK,
    });
  });

  it("a player reading another player's on-ramp order is refused as not found", async () => {
    const owner = await newPlayer();
    const other = await newPlayer();
    const created = await owner.client.post('/wallet/on-ramp/checkout', checkoutBody());
    const { purchaseId } = OnRampCheckoutSchema.parse(await created.json());

    const stolen = await other.client.get(`/wallet/on-ramp/orders/${purchaseId}`);
    const own = await owner.client.get(`/wallet/on-ramp/orders/${purchaseId}`);

    expect(stolen.status).toBe(404);
    expect(own.status).toBe(200);
  });

  it('an on-ramp checkout from a restricted player is refused', async () => {
    const { client, userId } = await newPlayer();
    await db().update(user).set({ rgBlocked: true }).where(eq(user.id, userId));
    await backfillPlayEligibility(db(), ledgerPlayEligibilityProjection(db()));

    const checkout = await client.post('/wallet/on-ramp/checkout', checkoutBody());
    const options = await client.get('/wallet/on-ramp/options');

    expect(checkout.status).toBe(403);
    expect(options.status).toBe(403);
  });

  it('an on-ramp checkout from a geo-blocked location is refused', async () => {
    const { client } = await newPlayer();
    const rule = {
      countryCode: GEO_BLOCKED_COUNTRY,
      redirectIp: false,
      kycRequired: true,
      confirm: true,
    };
    const blocked = await e2e.admin.put('/compliance/country-rules', {
      ...rule,
      blacklisted: true,
      expectedUpdatedAt: null,
    });
    expect(blocked.status).toBe(200);
    const stored = z.object({ updatedAt: z.string().nullable() }).parse(await blocked.json());
    try {
      const fromBlocked = await client.request('/wallet/on-ramp/checkout', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-real-ip': GEO_BLOCKED_IP },
        body: JSON.stringify(checkoutBody()),
      });
      const fromAllowed = await client.request('/wallet/on-ramp/checkout', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-real-ip': '203.0.113.20' },
        body: JSON.stringify(checkoutBody()),
      });

      expect(fromBlocked.status).toBe(403);
      expect(fromAllowed.status).toBe(200);
    } finally {
      await e2e.admin.put('/compliance/country-rules', {
        ...rule,
        blacklisted: false,
        expectedUpdatedAt: stored.updatedAt,
      });
    }
  });

  it('an on-ramp checkout whose address is listed after admission is refused as blocked and opens no order', async () => {
    const { client, userId } = await newPlayer();
    blockTestAddressAfterAsks(LISTED_AFTER_ADMISSION_IP, 1);
    try {
      const res = await client.request('/wallet/on-ramp/checkout', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-real-ip': LISTED_AFTER_ADMISSION_IP },
        body: JSON.stringify(checkoutBody()),
      });

      expect(res.status).toBe(403);
      expect(await readJson(res)).toMatchObject({ data: { code: 'ADDRESS_BLOCKED' } });
      expect(
        await db()
          .select({ id: walletOnRampOrder.id })
          .from(walletOnRampOrder)
          .where(eq(walletOnRampOrder.userId, userId)),
      ).toEqual([]);
    } finally {
      unblockTestAddress(LISTED_AFTER_ADMISSION_IP);
    }
  });

  it('an on-ramp checkout when no provider is available is refused as unavailable', async () => {
    const { client } = await registerAndMaterializePlayer(bare.app, {
      email: `on-ramp-${randomUUID()}@e2e.test`,
    });

    const res = await client.post('/wallet/on-ramp/checkout', checkoutBody());

    expect(res.status).toBe(409);
  });

  it('an on-ramp completion webhook credits nothing and only the on-chain deposit credits, once', async () => {
    const { client, userId } = await newPlayer();
    const created = await client.post('/wallet/on-ramp/checkout', checkoutBody());
    const { purchaseId } = OnRampCheckoutSchema.parse(await created.json());
    const rawBody = JSON.stringify({
      purchaseId,
      externalId: purchaseId,
      status: 'completed',
      txHash: `hash-${randomUUID()}`,
    });
    const complete = () =>
      e2e.app.app.request('/wallet/on-ramp/webhook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [TEST_ON_RAMP_SIGNATURE_HEADER]: signTestOnRampWebhook(rawBody),
        },
        body: rawBody,
      });

    const first = await complete();
    const repeat = await complete();

    expect(first.status).toBe(200);
    expect(repeat.status).toBe(200);
    const order = await client.get(`/wallet/on-ramp/orders/${purchaseId}`);
    expect(OnRampOrderSchema.parse(await order.json()).status).toBe('completed');
    expect(await balanceOf(e2e, userId, ON_RAMP_CURRENCY)).toBe('0');

    const address = await requestDepositAddress(client, ON_RAMP_CURRENCY, ON_RAMP_NETWORK);
    const onChain = {
      kind: 'deposit' as const,
      address,
      network: ON_RAMP_NETWORK,
      amount: '50',
      currency: ON_RAMP_CURRENCY,
      txHash: `hash-${randomUUID()}`,
      externalId: randomUUID(),
    };
    expect((await deliverWebhook(e2e, onChain)).status).toBe(200);
    await expect
      .poll(() => balanceOf(e2e, userId, ON_RAMP_CURRENCY), { timeout: 15_000 })
      .toBe(money('50'));
    expect((await deliverWebhook(e2e, onChain)).status).toBe(200);
    await complete();
    expect(await balanceOf(e2e, userId, ON_RAMP_CURRENCY)).toBe(money('50'));
    expect(await swapLegs(userId, ON_RAMP_CURRENCY)).toHaveLength(1);
  });

  it('a completed on-ramp order stays completed when the vendor later reports pending, processing, failed, cancelled or expired', async () => {
    const { client } = await newPlayer();
    const created = await client.post('/wallet/on-ramp/checkout', checkoutBody());
    const { purchaseId } = OnRampCheckoutSchema.parse(await created.json());
    const txHash = `hash-${randomUUID()}`;
    const report = (status: string) => {
      const rawBody = JSON.stringify({ purchaseId, externalId: purchaseId, status, txHash });
      return e2e.app.app.request('/wallet/on-ramp/webhook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [TEST_ON_RAMP_SIGNATURE_HEADER]: signTestOnRampWebhook(rawBody),
        },
        body: rawBody,
      });
    };
    expect((await report('completed')).status).toBe(200);

    for (const status of ['pending', 'processing', 'failed', 'cancelled', 'expired']) {
      expect((await report(status)).status).toBe(200);
      const order = await client.get(`/wallet/on-ramp/orders/${purchaseId}`);
      expect(OnRampOrderSchema.parse(await order.json()).status).toBe('completed');
    }
  });

  it('an on-ramp webhook with an invalid signature is rejected and credits nothing', async () => {
    const { client, userId } = await newPlayer();
    const created = await client.post('/wallet/on-ramp/checkout', checkoutBody());
    const { purchaseId } = OnRampCheckoutSchema.parse(await created.json());
    const rawBody = JSON.stringify({
      purchaseId,
      externalId: purchaseId,
      status: 'completed',
      txHash: `hash-${randomUUID()}`,
    });
    const post = (headers: Record<string, string>) =>
      e2e.app.app.request('/wallet/on-ramp/webhook', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: rawBody,
      });

    const forged = await post({ [TEST_ON_RAMP_SIGNATURE_HEADER]: '0'.repeat(64) });
    const unsigned = await post({});

    expect(forged.status).toBe(401);
    expect(unsigned.status).toBe(401);
    const order = await client.get(`/wallet/on-ramp/orders/${purchaseId}`);
    expect(OnRampOrderSchema.parse(await order.json()).status).toBe('pending');
    expect(await balanceOf(e2e, userId, ON_RAMP_CURRENCY)).toBe('0');

    const genuine = await post({ [TEST_ON_RAMP_SIGNATURE_HEADER]: signTestOnRampWebhook(rawBody) });
    expect(genuine.status).toBe(200);
    expect(await balanceOf(e2e, userId, ON_RAMP_CURRENCY)).toBe('0');
  });
});
