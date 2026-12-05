import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DRIZZLE } from '@openora/core/server';
import {
  ConvertTransferGrantsResultSchema,
  TRANSFER_GRANT_SOURCES,
  type TransferGrantSource,
} from '@openora/core/promo/contracts/bonus';
import { promoGrant, promoGrantEntry } from '@openora/core/promo/schema/bonus';
import { newPlayer, readJson, verifyKyc, type TestClient } from '../index.js';
import {
  balanceOf,
  bootWalletE2e,
  closeWalletE2e,
  readTurnover,
  readTurnoverEntries,
  turnoverPlugin,
  type WalletE2e,
} from './support/wallet.js';

const CONVERT_PATH = '/backoffice/promo/grants/convert-transfer-grants';
const DAY_MS = 24 * 60 * 60 * 1000;
const CURRENCY = 'USD';
const HELD_CASH = 1;

const SEEDED = [
  { source: 'gift', balance: '4', required: '8', progress: '2', remaining: '6' },
  { source: 'rain', balance: '2', required: '2', progress: '0', remaining: '2' },
  { source: 'donation', balance: '3', required: '6', progress: '1', remaining: '5' },
] as const satisfies ReadonlyArray<{ source: TransferGrantSource } & Record<string, string>>;

const totalCash = SEEDED.reduce((sum, grant) => sum + Number(grant.balance), 0);

let e2e: WalletE2e;

beforeAll(async () => {
  e2e = await bootWalletE2e([turnoverPlugin]);
});

afterAll(async () => {
  await closeWalletE2e(e2e);
});

async function heldPlayer() {
  const player = await newPlayer(e2e.app, 'grant-conversion');
  await verifyKyc(e2e.admin, player.userId);
  const credited = await e2e.admin.post('/wallet/manual-adjustments', {
    userId: player.userId,
    direction: 'credit',
    amount: String(HELD_CASH),
    currency: CURRENCY,
    reason: 'held cash before the conversion',
    idempotencyKey: randomUUID(),
  });
  expect(credited.status).toBe(200);
  return player;
}

function seedLiveTransferGrants(userId: string) {
  return e2e.app.container.get(DRIZZLE).db.transaction(async (tx) => {
    const inserted = await tx
      .insert(promoGrant)
      .values(
        SEEDED.map((grant) => ({
          userId,
          currency: CURRENCY,
          source: grant.source,
          sourceRef: `e2e-${grant.source}-${randomUUID()}`,
          offerId: null,
          terms: { wageringMultiplier: '1', expiryDays: 7, weights: [] },
          grantedAmount: grant.balance,
          bonusBalance: grant.balance,
          wageringRequired: grant.required,
          wageringProgress: grant.progress,
          status: 'active' as const,
          expiresAt: new Date(Date.now() + 7 * DAY_MS),
          activatedAt: new Date(),
        })),
      )
      .returning({ id: promoGrant.id, source: promoGrant.source });
    await tx.insert(promoGrantEntry).values(
      inserted.map(({ id, source }) => {
        const balance = SEEDED.find((grant) => grant.source === source)?.balance ?? '0';
        return {
          grantId: id,
          userId,
          currency: CURRENCY,
          type: 'grant' as const,
          bonusAmount: balance,
          balanceAfter: balance,
        };
      }),
    );
    return inserted;
  });
}

async function convert(dryRun: boolean) {
  const res = await e2e.admin.post(CONVERT_PATH, {
    sources: [...TRANSFER_GRANT_SOURCES],
    limit: 500,
    dryRun,
  });
  expect(res.status).toBe(200);
  return ConvertTransferGrantsResultSchema.parse(await res.json());
}

async function grantStatus(client: TestClient, grantId: string) {
  const res = await client.get(`/promo/grants/${grantId}`);
  expect(res.status).toBe(200);
  return ((await readJson(res)) as { status: string }).status;
}

const cash = async (userId: string) => Number(await balanceOf(e2e, userId, CURRENCY));

describe('live gift, rain and donation grants convert to turnover-locked cash', () => {
  it('previews without changes, pays cash with a turnover entry per grant, and converts nothing on a rerun', async () => {
    const player = await heldPlayer();
    const seeded = await seedLiveTransferGrants(player.userId);
    const ids = new Set(seeded.map((grant) => grant.id));
    const mine = (result: Awaited<ReturnType<typeof convert>>) =>
      result.converted.filter((grant) => ids.has(grant.grantId));

    const preview = mine(await convert(true));
    expect(preview).toHaveLength(SEEDED.length);
    for (const grant of seeded) {
      const terms = SEEDED.find((candidate) => candidate.source === grant.source);
      const row = preview.find((candidate) => candidate.grantId === grant.id);
      expect(row).toMatchObject({ userId: player.userId, currency: CURRENCY, entryStatus: null });
      expect(Number(row?.cash)).toBe(Number(terms?.balance));
      expect(Number(row?.requiredInCurrency)).toBe(Number(terms?.remaining));
    }
    expect(await cash(player.userId)).toBe(HELD_CASH);
    expect(await readTurnoverEntries(player.client)).toEqual([]);
    for (const grant of seeded) {
      expect(await grantStatus(player.client, grant.id)).toBe('active');
    }

    const converted = mine(await convert(false));
    expect(converted.map((row) => row.grantId).sort()).toEqual([...ids].sort());
    expect(converted.every((row) => row.entryStatus !== null)).toBe(true);
    expect(await cash(player.userId)).toBe(HELD_CASH + totalCash);
    const entries = await readTurnoverEntries(player.client);
    expect(entries).toHaveLength(SEEDED.length);
    expect(entries.every((entry) => entry.source === 'grant_conversion')).toBe(true);
    expect((await readTurnover(player.client)).locked).toBe(true);
    for (const grant of seeded) {
      expect(await grantStatus(player.client, grant.id)).toBe('completed');
    }

    expect(mine(await convert(false))).toEqual([]);
    expect(await cash(player.userId)).toBe(HELD_CASH + totalCash);
    expect(await readTurnoverEntries(player.client)).toHaveLength(SEEDED.length);
  });

  it('refuses a player and an anonymous caller', async () => {
    const player = await heldPlayer();
    const body = { sources: [...TRANSFER_GRANT_SOURCES], dryRun: true };

    expect((await player.client.post(CONVERT_PATH, body)).status).toBe(403);
    const anonymous = await e2e.app.app.request(CONVERT_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(anonymous.status).toBe(401);
  });
});
