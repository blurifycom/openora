import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { DRIZZLE } from '@openora/core/server';
import { paginated } from '@openora/core/contracts/kit';
import { WalletReconciliationFindingListItemSchema } from '@openora/core/wallet/contract';
import {
  wallet,
  walletDepositAddress,
  walletReconciliationFinding,
  walletTransaction,
} from '@openora/core/wallet/schema';
import { registerAndMaterializePlayer } from '../index.js';
import {
  bootWalletE2e,
  closeWalletE2e,
  deliverWebhook,
  newDepositScenario,
  newFundedPlayer,
  type WalletE2e,
} from './support/wallet.js';

let e2e: WalletE2e;

beforeAll(async () => {
  e2e = await bootWalletE2e();
}, 60_000);

afterAll(() => closeWalletE2e(e2e));

const db = () => e2e.app.container.get(DRIZZLE).db;

const FindingPageSchema = paginated(WalletReconciliationFindingListItemSchema);

type FindingRow = typeof walletReconciliationFinding.$inferInsert;

async function listFindings(query: Record<string, string | number>) {
  const params = new URLSearchParams(
    Object.entries(query).map(([key, value]) => [key, String(value)]),
  );
  const res = await e2e.admin.get(`/wallet/reconciliation?${params}`);
  expect(res.status).toBe(200);
  return FindingPageSchema.parse(await res.json());
}

const newPlayer = () =>
  registerAndMaterializePlayer(e2e.app, { email: `finding-${randomUUID()}@e2e.test` });

async function fileFinding(providerName: string, values: Partial<FindingRow> = {}) {
  const [row] = await db()
    .insert(walletReconciliationFinding)
    .values({
      runId: randomUUID(),
      providerName,
      kind: 'unattributed_deposit',
      externalId: randomUUID(),
      ...values,
    })
    .returning({ id: walletReconciliationFinding.id });
  return row!.id;
}

async function issueAddress(
  providerName: string,
  userId: string,
  address: string,
  tag: string | null = null,
) {
  await db()
    .insert(walletDepositAddress)
    .values({ userId, providerName, address, tag, currency: `C${randomUUID().slice(0, 8)}` });
}

async function depositTransactionOf(userId: string) {
  const [row] = await db()
    .select({ id: walletTransaction.id })
    .from(walletTransaction)
    .innerJoin(wallet, eq(wallet.id, walletTransaction.walletId))
    .where(and(eq(wallet.userId, userId), eq(walletTransaction.type, 'deposit')));
  return row!.id;
}

async function playerIdsOf(providerName: string) {
  const page = await listFindings({ providerName, limit: 100 });
  return new Map(page.items.map((item) => [item.id, item.playerId]));
}

describe('reconciliation list names the player a finding is about', () => {
  it('names the player of the wallet that owns the finding transaction', async () => {
    const funded = await newFundedPlayer(e2e);
    const provider = `p-${randomUUID()}`;
    const id = await fileFinding(provider, {
      kind: 'amount_mismatch',
      transactionId: await depositTransactionOf(funded.userId),
    });

    const playerIds = await playerIdsOf(provider);

    expect(playerIds.get(id)).toBe(funded.playerId);
    expect(playerIds.get(id)).not.toBe(funded.userId);
  });

  it('names the player a deposit address was issued to when no transaction is named', async () => {
    const owner = await newPlayer();
    const provider = `p-${randomUUID()}`;
    await issueAddress(provider, owner.userId, 'addr-owned', 'memo-1');
    const id = await fileFinding(provider, { address: 'addr-owned', tag: 'memo-1' });

    expect((await playerIdsOf(provider)).get(id)).toBe(owner.playerId);
  });

  it('names the depositing player on a below-minimum deposit the webhook filed', async () => {
    const player = await newDepositScenario(e2e);
    const event = player.deposit({ amount: '5' });
    expect((await deliverWebhook(e2e, event)).status).toBe(200);
    const [finding] = await db()
      .select()
      .from(walletReconciliationFinding)
      .where(eq(walletReconciliationFinding.externalId, event.externalId));

    expect(finding?.transactionId).toBeNull();
    expect((await playerIdsOf(finding!.providerName)).get(finding!.id)).toBe(player.playerId);
  });

  it('names nobody without a transaction or address, or for an address never issued', async () => {
    const provider = `p-${randomUUID()}`;
    const bare = await fileFinding(provider);
    const unissued = await fileFinding(provider, { address: `addr-${randomUUID()}` });
    const unknownTransaction = await fileFinding(provider, { transactionId: randomUUID() });

    const playerIds = await playerIdsOf(provider);

    expect(playerIds.get(bare)).toBeNull();
    expect(playerIds.get(unissued)).toBeNull();
    expect(playerIds.get(unknownTransaction)).toBeNull();
  });

  it('names nobody for a tag-less address issued to two players', async () => {
    const [first, second] = await Promise.all([newPlayer(), newPlayer()]);
    const provider = `p-${randomUUID()}`;
    await issueAddress(provider, first.userId, 'addr-shared');
    await issueAddress(provider, second.userId, 'addr-shared');
    const id = await fileFinding(provider, { address: 'addr-shared' });

    expect((await playerIdsOf(provider)).get(id)).toBeNull();
  });

  it('names nobody for an address issued under another provider', async () => {
    const owner = await newPlayer();
    const provider = `p-${randomUUID()}`;
    await issueAddress(`other-${provider}`, owner.userId, 'addr-elsewhere');
    const id = await fileFinding(provider, { address: 'addr-elsewhere' });

    expect((await playerIdsOf(provider)).get(id)).toBeNull();
  });

  it('prefers the transaction owner over the address owner', async () => {
    const funded = await newFundedPlayer(e2e);
    const addressOwner = await newPlayer();
    const provider = `p-${randomUUID()}`;
    await issueAddress(provider, addressOwner.userId, 'addr-other');
    const id = await fileFinding(provider, {
      transactionId: await depositTransactionOf(funded.userId),
      address: 'addr-other',
    });

    expect((await playerIdsOf(provider)).get(id)).toBe(funded.playerId);
  });

  it('keeps order, totals and filters across pages of mixed findings', async () => {
    const owner = await newPlayer();
    const provider = `p-${randomUUID()}`;
    await issueAddress(provider, owner.userId, 'addr-paged');
    const base = Date.now();
    const filed = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        fileFinding(provider, {
          address: i % 2 === 0 ? 'addr-paged' : null,
          status: i < 3 ? 'open' : 'resolved',
          kind: i === 0 ? 'amount_mismatch' : 'unattributed_deposit',
          createdAt: new Date(base - i * 1000),
        }),
      ),
    );

    const all = await listFindings({ providerName: provider, limit: 10 });
    const pages = await Promise.all(
      [1, 2, 3].map((page) => listFindings({ providerName: provider, limit: 2, page })),
    );

    expect(all.total).toBe(5);
    expect(all.items.map((item) => item.id)).toEqual(filed);
    expect(pages.map((page) => page.total)).toEqual([5, 5, 5]);
    expect(pages.flatMap((page) => page.items)).toEqual(all.items);
    expect(all.items.map((item) => item.playerId)).toEqual([
      owner.playerId,
      null,
      owner.playerId,
      null,
      owner.playerId,
    ]);

    const open = await listFindings({ providerName: provider, status: 'open', limit: 1, page: 2 });
    expect(open.total).toBe(3);
    expect(open.items.map((item) => [item.id, item.playerId])).toEqual([[filed[1], null]]);

    const kind = await listFindings({ providerName: provider, kind: 'amount_mismatch' });
    expect(kind.total).toBe(1);
    expect(kind.items.map((item) => [item.id, item.playerId])).toEqual([
      [filed[0], owner.playerId],
    ]);
  });

  it('refuses a non-admin with 403', async () => {
    const player = await newPlayer();
    expect((await player.client.get('/wallet/reconciliation')).status).toBe(403);
  });
});
