import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { BONUS_GRANTS } from '@openora/core/contracts';
import { DRIZZLE } from '@openora/core/server';
import { promoGrant } from '@openora/core/promo/schema/bonus';
import { TransactionResultSchema } from '@openora/core/wallet/contract';
import { wallet, walletTransaction } from '@openora/core/wallet/schema';
import {
  balanceOf,
  bootWalletE2e,
  closeWalletE2e,
  newFundedPlayer,
  postWithdrawal,
  type WalletE2e,
} from './support/wallet.js';

let e2e: WalletE2e;

beforeAll(async () => {
  e2e = await bootWalletE2e();
}, 60_000);

afterAll(() => closeWalletE2e(e2e));

const db = () => e2e.app.container.get(DRIZZLE).db;

async function grantBonus(userId: string, currency: string) {
  const outcome = await db().transaction((tx) =>
    e2e.app.container.get(BONUS_GRANTS).grant(tx, {
      userId,
      currency,
      amount: '5',
      source: 'deposit',
      sourceRef: randomUUID(),
      actor: { type: 'system' },
    }),
  );
  if (!outcome.ok) {
    throw new Error(`bonus grant refused: ${outcome.reason}`);
  }
  return outcome.grantId;
}

async function statusesOf(grantIds: string[]) {
  const rows = await db()
    .select({ id: promoGrant.id, status: promoGrant.status })
    .from(promoGrant)
    .where(inArray(promoGrant.id, grantIds));
  return Object.fromEntries(rows.map(({ id, status }) => [id, status]));
}

async function withdrawalsOf(userId: string) {
  return db()
    .select({ id: walletTransaction.id })
    .from(walletTransaction)
    .innerJoin(wallet, eq(wallet.id, walletTransaction.walletId))
    .where(and(eq(wallet.userId, userId), eq(walletTransaction.type, 'withdrawal')));
}

describe('a withdrawal forfeits only the bonuses the player acknowledged', () => {
  it('refuses while a live grant is missing from the list, then forfeits once every grant is acknowledged', async () => {
    const player = await newFundedPlayer(e2e);
    const seen = await grantBonus(player.userId, player.currency);
    const unseen = await grantBonus(player.userId, player.currency);
    const balanceBefore = await balanceOf(e2e, player.userId, player.currency);

    const refused = await postWithdrawal(player.client, player, {
      acknowledgedBonusGrantIds: [seen],
    });

    expect(refused.status).toBe(409);
    expect(refused.body).toEqual(
      expect.objectContaining({
        code: 'CONFLICT',
        data: { reason: 'bonus_forfeit_not_acknowledged', grantIds: [unseen] },
      }),
    );
    expect(await statusesOf([seen, unseen])).toEqual({ [seen]: 'active', [unseen]: 'active' });
    expect(await balanceOf(e2e, player.userId, player.currency)).toBe(balanceBefore);
    expect(await withdrawalsOf(player.userId)).toEqual([]);

    const idempotencyKey = randomUUID();
    const accepted = await postWithdrawal(player.client, player, {
      idempotencyKey,
      acknowledgedBonusGrantIds: [seen, unseen],
    });

    expect(accepted.status).toBe(200);
    expect(await statusesOf([seen, unseen])).toEqual({
      [seen]: 'forfeited',
      [unseen]: 'forfeited',
    });

    const replayed = await postWithdrawal(player.client, player, {
      idempotencyKey,
      acknowledgedBonusGrantIds: [],
    });

    expect(replayed.status).toBe(200);
    expect(TransactionResultSchema.parse(replayed.body).transactionId).toBe(
      TransactionResultSchema.parse(accepted.body).transactionId,
    );
    expect(await withdrawalsOf(player.userId)).toHaveLength(1);
  });

  it('refuses a request without a list while a live grant exists', async () => {
    const player = await newFundedPlayer(e2e);
    const grantId = await grantBonus(player.userId, player.currency);

    const refused = await postWithdrawal(player.client, player);

    expect(refused.status).toBe(409);
    expect(refused.body).toEqual(
      expect.objectContaining({
        data: { reason: 'bonus_forfeit_not_acknowledged', grantIds: [grantId] },
      }),
    );
    expect(await statusesOf([grantId])).toEqual({ [grantId]: 'active' });
    expect(await withdrawalsOf(player.userId)).toEqual([]);
  });
});
