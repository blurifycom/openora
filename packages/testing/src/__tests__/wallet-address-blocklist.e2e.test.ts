import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { DRIZZLE } from '@openora/core/server';
import { wallet, walletTransaction } from '@openora/core/wallet/schema';
import { readJson, type TestClient } from '../index.js';
import { blockTestAddress, unblockTestAddress } from '../test-address-blocklist-plugin.js';
import {
  balanceOf,
  bootWalletE2e,
  closeWalletE2e,
  newDepositScenario,
  newFundedPlayer,
  type WalletE2e,
} from './support/wallet.js';

const pluginPath = (file: string) => fileURLToPath(new URL(file, import.meta.url));

const BLOCKED_IP = '203.0.113.10';
const COUNTRY_BLOCKED_IP = '203.0.113.30';
const COUNTRY_BLOCKED = 'TR';
const OPEN_IP = '203.0.113.20';
const NETWORK = 'TESTCHAIN';
const RULES = '/compliance/country-rules';

let e2e: WalletE2e;

beforeAll(async () => {
  e2e = await bootWalletE2e([
    { id: 'testing-geo-ip', path: pluginPath('../test-geo-ip-plugin.ts') },
    { id: 'testing-address-blocklist', path: pluginPath('../test-address-blocklist-plugin.ts') },
  ]);
}, 120_000);

afterAll(() => closeWalletE2e(e2e));

afterEach(() => {
  unblockTestAddress(BLOCKED_IP);
  unblockTestAddress(COUNTRY_BLOCKED_IP);
});

const db = () => e2e.app.container.get(DRIZZLE).db;

const postFrom = async (client: TestClient, path: string, ip: string, body: unknown) => {
  const res = await client.request(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': ip },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await readJson(res)) as unknown };
};

const withdrawFrom = (
  ip: string,
  player: Awaited<ReturnType<typeof newFundedPlayer>>,
  overrides: Record<string, unknown> = {},
) =>
  postFrom(player.client, '/wallet/withdraw', ip, {
    amount: '10',
    currency: player.currency,
    network: NETWORK,
    idempotencyKey: randomUUID(),
    destinationAddress: player.destinationAddress,
    ...overrides,
  });

const withdrawalCount = async (userId: string) =>
  (
    await db()
      .select({ id: walletTransaction.id })
      .from(walletTransaction)
      .innerJoin(wallet, eq(wallet.id, walletTransaction.walletId))
      .where(and(eq(wallet.userId, userId), eq(walletTransaction.type, 'withdrawal')))
  ).length;

const REFUSED = {
  status: 403,
  body: expect.objectContaining({ code: 'FORBIDDEN', data: { code: 'ADDRESS_BLOCKED' } }),
};

describe('a withdrawal and a new deposit address are refused for a blocked address only', () => {
  it('refuses the withdrawal before any money moves and honours the list on the very next request', async () => {
    const player = await newFundedPlayer(e2e);
    const balance = await balanceOf(e2e, player.userId, player.currency);

    blockTestAddress(BLOCKED_IP);
    expect(await withdrawFrom(BLOCKED_IP, player)).toEqual(REFUSED);
    expect(await balanceOf(e2e, player.userId, player.currency)).toBe(balance);
    expect(await withdrawalCount(player.userId)).toBe(0);

    unblockTestAddress(BLOCKED_IP);
    expect((await withdrawFrom(BLOCKED_IP, player)).status).toBe(200);
    expect(await withdrawalCount(player.userId)).toBe(1);

    blockTestAddress(BLOCKED_IP);
    expect(await withdrawFrom(BLOCKED_IP, player)).toEqual(REFUSED);
    expect(await withdrawalCount(player.userId)).toBe(1);
  });

  it('does not refuse a withdrawal from another address while one address is blocked', async () => {
    const player = await newFundedPlayer(e2e);
    blockTestAddress(BLOCKED_IP);

    expect((await withdrawFrom(OPEN_IP, player)).status).toBe(200);
  });

  it('refuses a deposit address, new or already issued, from a blocked address', async () => {
    const fresh = await newDepositScenario(e2e, { requestAddress: false });
    const issued = await newDepositScenario(e2e);
    blockTestAddress(BLOCKED_IP);

    expect(
      await postFrom(fresh.client, '/wallet/deposits/address', BLOCKED_IP, {
        currency: fresh.currency,
        network: NETWORK,
      }),
    ).toEqual(REFUSED);
    expect(
      await postFrom(issued.client, '/wallet/deposits/address', BLOCKED_IP, {
        currency: issued.currency,
        network: NETWORK,
      }),
    ).toEqual(REFUSED);

    const open = await postFrom(fresh.client, '/wallet/deposits/address', OPEN_IP, {
      currency: fresh.currency,
      network: NETWORK,
    });
    expect(open.status).toBe(200);
  });

  it('leaves a withdrawal from a blocked country alone, since only the address list applies', async () => {
    const player = await newFundedPlayer(e2e);
    const rules = (await readJson(await e2e.admin.get(RULES))) as {
      countryCode: string;
      updatedAt: string | null;
    }[];
    const stored = rules.find((rule) => rule.countryCode === COUNTRY_BLOCKED);
    const blacklist = await e2e.admin.put(RULES, {
      countryCode: COUNTRY_BLOCKED,
      blacklisted: true,
      redirectIp: false,
      kycRequired: true,
      mirrorUrl: null,
      expectedUpdatedAt: stored?.updatedAt ?? null,
      confirm: true,
    });
    expect(blacklist.status, await blacklist.clone().text()).toBe(200);

    const visitor = await e2e.app.app.request('/compliance/geo-check', {
      headers: { 'x-real-ip': COUNTRY_BLOCKED_IP },
    });
    expect(await readJson(visitor)).toMatchObject({ allowed: false, countryCode: COUNTRY_BLOCKED });

    expect((await withdrawFrom(COUNTRY_BLOCKED_IP, player)).status).toBe(200);
  });
});
