import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, type RedisClientType } from 'redis';
import { auditLog } from '@openora/core/audit/schema';
import { JOB_QUEUE, queue } from '@openora/core/contracts';
import { gamification } from '@openora/core/promo/contracts';
import { notification } from '@openora/core/engagement/schema/notifications';
import { exchangeRateQuote } from '@openora/core/fx/schema/exchange-rate';
import { promoGrant } from '@openora/core/promo/schema/bonus';
import {
  promoPlayerRank,
  promoRankConfig,
  promoRankPeriodPayout,
  promoRankPeriodicReward,
  promoRankTier,
} from '@openora/core/promo/schema/gamification';
import { DRIZZLE, moneyAdd, moneyCompare, moneyEquals } from '@openora/core/server';
import { wallet, walletBalance, walletTransaction } from '@openora/core/wallet/schema';
import {
  asAdmin,
  asPlayer,
  bootE2e,
  closeE2e,
  eventually,
  flushAudit,
  playEligibilityProjected,
  readJson,
  registerAndMaterializePlayer,
  type E2e,
  type TestClient,
} from '../index.js';

type Reward = typeof promoRankPeriodicReward.$inferSelect;
type Player = Awaited<ReturnType<typeof registerAndMaterializePlayer>> & { email: string };
type PeriodKind = 'daily' | 'weekly' | 'monthly';

const DAY_MS = 86_400_000;
const CLAIM_PATH = '/promo/ranks/rewards';
const ADMIN_REWARDS_PATH = '/backoffice/promo/ranks/rewards';
const RANK_LADDER_PATH = '/backoffice/promo/ranks';
const RANK_CONFIG_PATH = '/backoffice/promo/ranks/config';
const PAYOUT_QUEUE = 'promo-rank-payout';
const SWEEP_QUEUE = 'promo-rakeback-sweep';
const BONUS_TERMS = { wageringMultiplier: '1', expiryDays: 7 };
const CLAIM_TERMS = { payout: 'claim' };
const REFUSE_GRANT_FUNCTION = 'refuse_rank_grant_for_player';

let e2e: E2e;
let admin: TestClient;
let redis: RedisClientType;

beforeAll(async () => {
  e2e = await bootE2e();
  admin = await asAdmin(e2e.app.app);
  const ladder = await admin.put(RANK_LADDER_PATH, {
    currency: 'USD',
    tiers: [
      {
        key: 'bronze',
        name: 'Bronze',
        wagerThreshold: '0',
        rakebackPercent: '0',
        dailyBonus: '0.5',
        weeklyBonus: '1',
        monthlyBonus: null,
        levelUpBonus: null,
        dailyBonusPercent: null,
      },
    ],
  });
  expect(ladder.status, await ladder.clone().text()).toBe(200);
  redis = createClient({ url: e2e.app.redisUrl });
  await redis.connect();
}, 120_000);

afterAll(async () => {
  await redis?.quit();
  await closeE2e(e2e);
});

const db = () => e2e.app.container.get(DRIZZLE).db;

async function eligiblePlayer(prefix: string): Promise<Player> {
  const email = `${prefix}-${randomUUID()}@e2e.test`;
  const account = await registerAndMaterializePlayer(e2e.app, { email });
  await eventually(() => playEligibilityProjected(e2e, account.userId));
  return { ...account, email };
}

async function rankedPlayer(prefix: string): Promise<Player> {
  const player = await eligiblePlayer(prefix);
  const [tier] = await db()
    .select({ id: promoRankTier.id })
    .from(promoRankTier)
    .where(eq(promoRankTier.key, 'bronze'));
  if (!tier) {
    throw new Error('bronze tier missing');
  }
  await db().insert(promoPlayerRank).values({
    userId: player.userId,
    currency: 'USD',
    tierId: tier.id,
  });
  return player;
}

async function insertReward(
  userId: string,
  over: Partial<Pick<Reward, 'kind' | 'amount' | 'currency' | 'status' | 'createdAt'>> = {},
): Promise<string> {
  const status = over.status ?? 'claimable';
  const settled =
    status === 'claimable' ? {} : { settledAt: new Date(), transactionId: randomUUID() };
  const [row] = await db()
    .insert(promoRankPeriodicReward)
    .values({
      userId,
      kind: over.kind ?? 'weekly',
      periodKey: `period-${randomUUID()}`,
      periodStart: new Date(Date.now() - 7 * DAY_MS),
      periodEnd: new Date(Date.now() - DAY_MS),
      tierId: randomUUID(),
      ladderCurrency: 'USD',
      ladderAmount: over.amount ?? '2',
      currency: over.currency ?? 'USD',
      amount: over.amount ?? '2',
      status,
      ...settled,
      ...(over.createdAt ? { createdAt: over.createdAt } : {}),
    })
    .returning({ id: promoRankPeriodicReward.id });
  if (!row) {
    throw new Error('reward insert returned no row');
  }
  return row.id;
}

async function balanceOf(userId: string, currency = 'USD'): Promise<string> {
  const [row] = await db()
    .select({ amount: walletBalance.amount })
    .from(walletBalance)
    .innerJoin(wallet, eq(wallet.id, walletBalance.walletId))
    .where(and(eq(wallet.userId, userId), eq(walletBalance.currency, currency)));
  return row?.amount ?? '0';
}

async function rewardCredits(userId: string) {
  return db()
    .select({
      id: walletTransaction.id,
      amount: walletTransaction.amount,
      providerRefId: walletTransaction.providerRefId,
    })
    .from(walletTransaction)
    .innerJoin(wallet, eq(wallet.id, walletTransaction.walletId))
    .where(
      and(
        eq(wallet.userId, userId),
        eq(walletTransaction.type, 'cashback'),
        eq(walletTransaction.providerName, gamification.RANK_PERIODIC_REWARD_PROVIDER_NAME),
      ),
    );
}

async function rewardRow(rewardId: string): Promise<Reward> {
  const [row] = await db()
    .select()
    .from(promoRankPeriodicReward)
    .where(eq(promoRankPeriodicReward.id, rewardId));
  if (!row) {
    throw new Error(`reward ${rewardId} not found`);
  }
  return row;
}

async function rewardsOf(userId: string) {
  return db()
    .select()
    .from(promoRankPeriodicReward)
    .where(eq(promoRankPeriodicReward.userId, userId));
}

async function rankGrantsOf(userId: string) {
  return db()
    .select()
    .from(promoGrant)
    .where(and(eq(promoGrant.userId, userId), eq(promoGrant.source, 'rank')));
}

async function pinnedPeriodOf(kind: PeriodKind) {
  const [row] = await db()
    .select({ periodKey: promoRankPeriodPayout.periodKey, terms: promoRankPeriodPayout.terms })
    .from(promoRankPeriodPayout)
    .where(eq(promoRankPeriodPayout.kind, kind));
  if (!row) {
    throw new Error(`no period pinned for ${kind}`);
  }
  return row;
}

async function periodSettled(kind: PeriodKind) {
  const [row] = await db()
    .select({ paidThrough: promoRankConfig.paidThrough })
    .from(promoRankConfig);
  return row?.paidThrough[kind] !== undefined;
}

async function resetPeriodRuns() {
  await db().update(promoRankConfig).set({ paidThrough: {} });
  await db().delete(promoRankPeriodPayout);
}

const configBody = (rewards: Record<string, unknown>, payoutCurrency = 'USD') => ({
  payoutCurrency,
  eligibleProducts: ['casino'],
  rakebackEligibleProducts: ['casino'],
  rankChallengeEligibleProducts: ['casino'],
  periodicRequiresActivity: false,
  rewards,
});

async function setRankRewards(rewards: Record<string, unknown>, payoutCurrency = 'USD') {
  const res = await admin.put(RANK_CONFIG_PATH, configBody(rewards, payoutCurrency));
  expect(res.status, await res.clone().text()).toBe(200);
  return res;
}

async function readRankConfig() {
  const res = await admin.get(RANK_CONFIG_PATH);
  expect(res.status).toBe(200);
  return gamification.RankConfigSchema.parse(await res.json());
}

async function runJob(name: string, payload: object) {
  const { id } = await e2e.app.container.get(JOB_QUEUE).enqueue(queue(name), payload);
  await expect
    .poll(() => redis.zScore(`bull:${name}:completed`, id), { timeout: 30_000 })
    .not.toBeNull();
}

async function refuseRankGrantsFor(userId: string) {
  await db().execute(
    sql.raw(`create function ${REFUSE_GRANT_FUNCTION}() returns trigger language plpgsql as $$
      begin
        if new.user_id = '${userId}' then
          raise exception 'injected grant failure';
        end if;
        return new;
      end $$`),
  );
  await db().execute(
    sql.raw(
      `create trigger ${REFUSE_GRANT_FUNCTION} before insert on promo_grant for each row execute function ${REFUSE_GRANT_FUNCTION}()`,
    ),
  );
}

async function liftRankGrantRefusal() {
  await db().execute(sql.raw(`drop trigger if exists ${REFUSE_GRANT_FUNCTION} on promo_grant`));
  await db().execute(sql.raw(`drop function if exists ${REFUSE_GRANT_FUNCTION}()`));
}

async function notificationTypes(client: TestClient) {
  const res = await client.get('/notifications');
  expect(res.status).toBe(200);
  return ((await readJson(res)) as { items: { type: string }[] }).items.map((row) => row.type);
}

const claim = (client: TestClient, rewardId: string, idempotencyKey = randomUUID()) =>
  client.post(`${CLAIM_PATH}/${rewardId}/claim`, { rewardId, idempotencyKey });

const playerRewards = async (client: TestClient) => {
  const res = await client.get(CLAIM_PATH);
  expect(res.status, await res.clone().text()).toBe(200);
  return gamification.RankPeriodicRewardsSchema.parse(await res.json());
};

async function onlyClaimable(client: TestClient) {
  const { claimable } = await playerRewards(client);
  const [reward] = claimable;
  if (claimable.length !== 1 || !reward) {
    throw new Error(`expected one claimable reward, got ${claimable.length}`);
  }
  return reward;
}

async function adminRewardsOf(userId: string) {
  const res = await admin.get(`${ADMIN_REWARDS_PATH}?userId=${userId}`);
  expect(res.status).toBe(200);
  return ((await readJson(res)) as { items: { transactionId: string | null; status: string }[] })
    .items;
}

async function startCoolingOff(userId: string) {
  const res = await admin.post(`/compliance/players/${userId}/cooling-off`, {
    durationHours: 24,
    reason: 'player request',
  });
  expect(res.status, await res.clone().text()).toBe(200);
}

async function liftCoolingOff(userId: string) {
  const res = await admin.post(`/compliance/players/${userId}/cooling-off/lift`, {
    reason: 'support request',
  });
  expect(res.status, await res.clone().text()).toBe(200);
}

async function setPlayerStatus(player: Player, status: 'active' | 'suspended') {
  const res = await admin.patch(`/players/${player.playerId}`, { status });
  expect(res.status, await res.clone().text()).toBe(200);
  await eventually(() => playEligibilityProjected(e2e, player.userId));
}

describe('claiming a rank periodic reward', () => {
  it('pays a claim once into the wallet with a credit row, an audit row and an admin link to the credit', async () => {
    const player = await eligiblePlayer('claim-once');
    const rewardId = await insertReward(player.userId, { kind: 'weekly', amount: '4.5' });
    const before = await balanceOf(player.userId);
    const key = randomUUID();

    const first = await claim(player.client, rewardId, key);
    expect(first.status).toBe(200);
    const body = await readJson(first);
    expect(body).toMatchObject({ rewardId, kind: 'weekly', currency: 'USD' });
    expect(moneyEquals(body.amount, '4.5')).toBe(true);

    expect(moneyEquals(await balanceOf(player.userId), moneyAdd(before, '4.5'))).toBe(true);
    const credits = await rewardCredits(player.userId);
    expect(credits).toHaveLength(1);
    const [credit] = credits;
    if (!credit) {
      throw new Error('reward credit missing');
    }
    expect(credit).toMatchObject({ providerRefId: rewardId });
    expect(moneyEquals(credit.amount, '4.5')).toBe(true);

    const row = await rewardRow(rewardId);
    expect(row).toMatchObject({
      status: 'claimed',
      idempotencyKey: key,
      transactionId: credit.id,
    });

    const listed = await playerRewards(player.client);
    expect(listed.claimable).toHaveLength(0);
    expect(listed.recent.map((reward) => [reward.id, reward.status])).toEqual([
      [rewardId, 'claimed'],
    ]);
    expect((await adminRewardsOf(player.userId)).map((reward) => reward.transactionId)).toEqual([
      credits[0]?.id,
    ]);

    await flushAudit(e2e.app);
    const audits = await db()
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(
        and(eq(auditLog.resourceId, rewardId), eq(auditLog.action, 'promo.rank_reward.claimed')),
      );
    expect(audits).toHaveLength(1);

    const replay = await claim(player.client, rewardId, key);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(body);
    expect(moneyEquals(await balanceOf(player.userId), moneyAdd(before, '4.5'))).toBe(true);
    expect(await rewardCredits(player.userId)).toHaveLength(1);
  });

  it('stores a claim kind as the claim alone, drops wagering terms and refuses level-up as a claim', async () => {
    await setRankRewards({ weekly: CLAIM_TERMS });
    const before = await readRankConfig();
    expect(before.rewards.weekly).toStrictEqual({ payout: 'claim' });

    const dirty = await admin.put(RANK_CONFIG_PATH, {
      ...configBody({
        ...before.rewards,
        weekly: { payout: 'claim', wageringMultiplier: '5', expiryDays: 3, maxBet: '1' },
      }),
    });
    expect(dirty.status).toBe(200);
    expect((await readRankConfig()).rewards.weekly).toStrictEqual({ payout: 'claim' });

    for (const levelUp of [
      { payout: 'claim' },
      { wageringMultiplier: '3', expiryDays: 14, payout: 'claim' },
    ]) {
      const refused = await admin.put(RANK_CONFIG_PATH, {
        ...configBody({ ...before.rewards, levelUp }),
      });
      expect(refused.status).toBe(400);
    }
    expect((await readRankConfig()).rewards.levelUp).toStrictEqual(before.rewards.levelUp);
  });

  it('a weekly claim run leaves one claimable row and one notice, a daily bonus in the same run stays a bonus, and claiming pays cash once', async () => {
    const player = await rankedPlayer('period-weekly');
    await setRankRewards({ daily: BONUS_TERMS, weekly: CLAIM_TERMS });
    await resetPeriodRuns();

    await runJob(PAYOUT_QUEUE, { kind: 'daily' });
    await runJob(PAYOUT_QUEUE, { kind: 'weekly' });

    const weeklyPinned = await pinnedPeriodOf('weekly');
    const listed = await playerRewards(player.client);
    expect(listed.claimBlockedBy).toBeNull();
    expect(listed.recent).toHaveLength(0);
    expect(listed.claimable.map((row) => [row.kind, row.periodKey])).toEqual([
      ['weekly', weeklyPinned.periodKey],
    ]);
    await expect
      .poll(
        async () =>
          (await notificationTypes(player.client)).filter(
            (type) => type === 'rank.reward.claimable',
          ),
        { timeout: 15_000 },
      )
      .toHaveLength(1);
    expect((await rewardsOf(player.userId)).map((row) => row.kind)).toEqual(['weekly']);
    const dailyPinned = await pinnedPeriodOf('daily');
    const grants = await rankGrantsOf(player.userId);
    expect(grants.map((grant) => grant.sourceRef)).toEqual([dailyPinned.periodKey]);
    const [daily] = grants;
    if (!daily) {
      throw new Error('daily rank grant missing');
    }
    expect(moneyCompare(daily.wageringRequired, '0')).toBe(1);

    const reward = await onlyClaimable(player.client);
    const before = await balanceOf(player.userId);
    const claimed = await claim(player.client, reward.id);
    expect(claimed.status).toBe(200);
    expect(await claimed.json()).toMatchObject({ rewardId: reward.id, kind: 'weekly' });
    expect(moneyEquals(await balanceOf(player.userId), moneyAdd(before, reward.amount))).toBe(true);
    const credits = await rewardCredits(player.userId);
    expect(credits).toHaveLength(1);
    const after = await playerRewards(player.client);
    expect(after.claimable).toHaveLength(0);
    expect(after.recent.map((row) => [row.id, row.status])).toEqual([[reward.id, 'claimed']]);
    const [adminRow] = await adminRewardsOf(player.userId);
    expect(adminRow?.transactionId).toBe(credits[0]?.id);

    await runJob(PAYOUT_QUEUE, { kind: 'weekly' });
    expect((await rewardsOf(player.userId)).filter((row) => row.kind === 'weekly')).toHaveLength(1);
  });

  it('a claim run leaves no row or notice for a closed, suspended, self-excluded or cooling-off player, and the period settles', async () => {
    const active = await rankedPlayer('period-active');
    const closed = await rankedPlayer('period-closed');
    const suspended = await rankedPlayer('period-suspended');
    const excluded = await rankedPlayer('period-excluded');
    const coolingOff = await rankedPlayer('period-cooling');
    await setRankRewards({ weekly: CLAIM_TERMS });
    await resetPeriodRuns();

    const removed = await admin.del(`/players/${closed.playerId}`);
    expect(removed.status, await removed.clone().text()).toBe(200);
    await setPlayerStatus(suspended, 'suspended');
    const selfExcluded = await excluded.client.post('/compliance/rg/self-exclusion', {
      isPermanent: true,
      confirm: true,
    });
    expect(selfExcluded.status, await selfExcluded.clone().text()).toBe(200);
    await startCoolingOff(coolingOff.userId);

    await runJob(PAYOUT_QUEUE, { kind: 'weekly' });

    expect(await rewardsOf(active.userId)).toHaveLength(1);
    await expect
      .poll(() => notificationTypes(active.client), { timeout: 15_000 })
      .toContain('rank.reward.claimable');
    for (const blocked of [closed, suspended, excluded, coolingOff]) {
      expect(await rewardsOf(blocked.userId)).toHaveLength(0);
      expect(
        await db()
          .select()
          .from(notification)
          .where(
            and(
              eq(notification.userId, blocked.userId),
              eq(notification.type, 'rank.reward.claimable'),
            ),
          ),
      ).toEqual([]);
    }
    expect(await periodSettled('weekly')).toBe(true);
  });

  it('a period held by a failing bonus insert stays unsettled, then finishes as bonus after a switch to claim', async () => {
    const failing = await rankedPlayer('period-held');
    const paid = await rankedPlayer('period-paid');
    await setRankRewards({ weekly: BONUS_TERMS });
    await resetPeriodRuns();

    await refuseRankGrantsFor(failing.userId);
    try {
      await runJob(PAYOUT_QUEUE, { kind: 'weekly' });

      expect(await periodSettled('weekly')).toBe(false);
      expect(await rankGrantsOf(paid.userId)).toHaveLength(1);
      expect(await rankGrantsOf(failing.userId)).toHaveLength(0);
      expect((await pinnedPeriodOf('weekly')).terms).not.toHaveProperty('payout', 'claim');
    } finally {
      await liftRankGrantRefusal();
    }

    await setRankRewards({ weekly: CLAIM_TERMS });
    await runJob(PAYOUT_QUEUE, { kind: 'weekly' });

    expect(await periodSettled('weekly')).toBe(true);
    expect(await rankGrantsOf(failing.userId)).toHaveLength(1);
    expect(await rewardsOf(failing.userId)).toHaveLength(0);
    expect(await rewardsOf(paid.userId)).toHaveLength(0);
  });

  it('switching a kind back to bonus leaves the waiting row claimable, and claiming it still pays cash', async () => {
    const player = await rankedPlayer('period-switch');
    await setRankRewards({ weekly: CLAIM_TERMS });
    await resetPeriodRuns();
    await runJob(PAYOUT_QUEUE, { kind: 'weekly' });
    const reward = await onlyClaimable(player.client);

    await setRankRewards({ weekly: BONUS_TERMS });
    expect((await readRankConfig()).rewards.weekly).not.toHaveProperty('payout');
    expect((await playerRewards(player.client)).claimable.map((row) => row.id)).toEqual([
      reward.id,
    ]);

    const before = await balanceOf(player.userId);
    const claimed = await claim(player.client, reward.id);
    expect(claimed.status).toBe(200);
    expect(moneyEquals(await balanceOf(player.userId), moneyAdd(before, reward.amount))).toBe(true);
  });

  it('a BTC claim is converted at the rate of the period close and keeps that amount after a later rate change', async () => {
    const player = await rankedPlayer('period-btc');
    await db().insert(exchangeRateQuote).values({
      baseCurrency: 'BTC',
      quoteCurrency: 'USD',
      rate: '50000',
      providerAsOf: new Date(),
    });
    await setRankRewards({ weekly: CLAIM_TERMS }, 'BTC');
    await resetPeriodRuns();

    await runJob(PAYOUT_QUEUE, { kind: 'weekly' });

    const reward = await onlyClaimable(player.client);
    expect(reward.currency).toBe('BTC');
    const stored = reward.amount;
    expect(moneyEquals(stored, '0.00002')).toBe(true);

    await db()
      .update(exchangeRateQuote)
      .set({ rate: '100000' })
      .where(
        and(eq(exchangeRateQuote.baseCurrency, 'BTC'), eq(exchangeRateQuote.quoteCurrency, 'USD')),
      );
    const before = await balanceOf(player.userId, 'BTC');

    const claimed = await claim(player.client, reward.id);

    expect(claimed.status).toBe(200);
    expect(await claimed.json()).toMatchObject({ currency: 'BTC' });
    expect(moneyEquals(await balanceOf(player.userId, 'BTC'), moneyAdd(before, stored))).toBe(true);
  });

  it('answers a key sent twice, in parallel and later, with one body and one payment, and refuses that key on another reward', async () => {
    const player = await eligiblePlayer('claim-key');
    const first = await insertReward(player.userId, { kind: 'daily', amount: '2' });
    const second = await insertReward(player.userId, { kind: 'weekly', amount: '3' });
    const before = await balanceOf(player.userId);
    const key = randomUUID();

    const [a, b] = await Promise.all([
      claim(player.client, first, key),
      claim(player.client, first, key),
    ]);
    const later = await claim(player.client, first, key);

    expect([a.status, b.status, later.status]).toEqual([200, 200, 200]);
    const body = await a.json();
    expect(await b.json()).toEqual(body);
    expect(await later.json()).toEqual(body);
    expect(moneyEquals(await balanceOf(player.userId), moneyAdd(before, '2'))).toBe(true);

    const reused = await claim(player.client, second, key);
    expect(reused.status).toBe(409);
    expect(await reused.text()).toContain('idempotency_key_reused');
    expect((await playerRewards(player.client)).claimable.map((row) => row.id)).toEqual([second]);
    expect(await rewardCredits(player.userId)).toHaveLength(1);
  });

  it('pays two parallel claims of one reward once and refuses the loser as already claimed', async () => {
    const player = await eligiblePlayer('claim-race');
    const rewardId = await insertReward(player.userId, { amount: '2' });
    const before = await balanceOf(player.userId);

    const attempts = await Promise.all([
      claim(player.client, rewardId),
      claim(player.client, rewardId),
    ]);

    expect(attempts.map((res) => res.status).sort((x, y) => x - y)).toEqual([200, 409]);
    const loser = attempts.find((res) => res.status === 409);
    expect(await loser?.text()).toContain('already_claimed');
    expect(moneyEquals(await balanceOf(player.userId), moneyAdd(before, '2'))).toBe(true);
    expect(await rewardCredits(player.userId)).toHaveLength(1);
  });

  it("pays nothing for another player's reward, an unknown id, a signed-out call, a player listing the backoffice rows, or a malformed claim", async () => {
    const owner = await eligiblePlayer('claim-owner');
    const other = await eligiblePlayer('claim-other');
    const rewardId = await insertReward(owner.userId, { amount: '2' });
    const paidId = await insertReward(owner.userId, { status: 'auto_paid', amount: '1' });
    const otherBefore = await balanceOf(other.userId);
    const ownerBefore = await balanceOf(owner.userId);

    expect((await claim(other.client, rewardId)).status).toBe(404);
    expect((await claim(other.client, randomUUID())).status).toBe(404);
    expect(moneyEquals(await balanceOf(other.userId), otherBefore)).toBe(true);
    expect((await playerRewards(other.client)).claimable).toHaveLength(0);

    const anonymous = await e2e.app.app.request(`${CLAIM_PATH}/${rewardId}/claim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ rewardId, idempotencyKey: randomUUID() }),
    });
    expect(anonymous.status).toBe(401);
    const anonymousList = await e2e.app.app.request(CLAIM_PATH);
    expect(anonymousList.status).toBe(401);
    expect((await owner.client.get(`${ADMIN_REWARDS_PATH}?userId=${owner.userId}`)).status).toBe(
      403,
    );

    for (const idempotencyKey of ['', 'not-a-uuid', 'a'.repeat(5000)]) {
      const res = await owner.client.post(`${CLAIM_PATH}/${rewardId}/claim`, {
        rewardId,
        idempotencyKey,
      });
      expect(res.status).toBe(400);
    }
    const malformedId = await owner.client.post(`${CLAIM_PATH}/not-a-uuid/claim`, {
      rewardId: 'not-a-uuid',
      idempotencyKey: randomUUID(),
    });
    expect(malformedId.status).toBe(400);

    const paid = await claim(owner.client, paidId);
    expect(paid.status).toBe(409);
    expect(await paid.text()).toContain('already_claimed');
    expect(moneyEquals(await balanceOf(owner.userId), ownerBefore)).toBe(true);
    expect(await rewardCredits(owner.userId)).toHaveLength(0);
  });

  it('lists at most 20 paid rewards as recent and leaves claimable ones out of it', async () => {
    const player = await eligiblePlayer('claim-recent');
    const rewardId = await insertReward(player.userId, { amount: '2' });
    for (let index = 0; index < 22; index += 1) {
      await insertReward(player.userId, { status: 'claimed', amount: '0.1' });
    }

    const { claimable, recent } = await playerRewards(player.client);

    expect(claimable.map((row) => row.id)).toEqual([rewardId]);
    expect(recent).toHaveLength(20);
    expect(recent.every((row) => row.status !== 'claimable')).toBe(true);
  });

  it('pays every claimable reward once as auto-paid when the player self-excludes, and nothing more after', async () => {
    const player = await eligiblePlayer('claim-excluded');
    await insertReward(player.userId, { kind: 'daily', amount: '1.25' });
    await insertReward(player.userId, { kind: 'weekly', amount: '3' });
    const before = await balanceOf(player.userId);

    const excluded = await player.client.post('/compliance/rg/self-exclusion', {
      isPermanent: true,
      confirm: true,
    });
    expect(excluded.status, await excluded.clone().text()).toBe(200);

    await expect
      .poll(async () => (await rewardsOf(player.userId)).map((row) => row.status).sort(), {
        timeout: 15_000,
      })
      .toEqual(['auto_paid', 'auto_paid']);
    expect(moneyEquals(await balanceOf(player.userId), moneyAdd(before, '4.25'))).toBe(true);
    const credits = await rewardCredits(player.userId);
    expect(credits).toHaveLength(2);
    expect((await adminRewardsOf(player.userId)).every((row) => row.transactionId !== null)).toBe(
      true,
    );

    await runJob(SWEEP_QUEUE, {});
    expect(moneyEquals(await balanceOf(player.userId), moneyAdd(before, '4.25'))).toBe(true);
    expect(await rewardCredits(player.userId)).toHaveLength(2);
  });

  it('ends the session and refuses sign-in during cooling-off, keeps the reward claimable, and pays it once the cooling-off is lifted', async () => {
    const player = await eligiblePlayer('claim-cooling');
    const rewardId = await insertReward(player.userId, { amount: '2' });
    const before = await balanceOf(player.userId);

    await startCoolingOff(player.userId);
    expect((await claim(player.client, rewardId)).status).toBe(401);
    await expect(asPlayer(e2e.app.app, { email: player.email })).rejects.toThrow(/403.*RG_BLOCKED/);
    expect(moneyEquals(await balanceOf(player.userId), before)).toBe(true);
    expect((await adminRewardsOf(player.userId))[0]?.status).toBe('claimable');

    await liftCoolingOff(player.userId);
    const released = await asPlayer(e2e.app.app, { email: player.email });
    expect((await playerRewards(released)).claimBlockedBy).toBeNull();
    expect((await claim(released, rewardId)).status).toBe(200);
    expect(moneyEquals(await balanceOf(player.userId), moneyAdd(before, '2'))).toBe(true);
  });

  it('ends the session and refuses sign-in on a suspended account, keeps the reward claimable, and pays it once the account is active again', async () => {
    const player = await eligiblePlayer('claim-suspended');
    const rewardId = await insertReward(player.userId, { amount: '2' });
    const before = await balanceOf(player.userId);

    await setPlayerStatus(player, 'suspended');
    expect((await claim(player.client, rewardId)).status).toBe(401);
    await expect(asPlayer(e2e.app.app, { email: player.email })).rejects.toThrow(
      /403.*ACCOUNT_SUSPENDED/,
    );
    expect(moneyEquals(await balanceOf(player.userId), before)).toBe(true);
    expect((await adminRewardsOf(player.userId))[0]?.status).toBe('claimable');

    await setPlayerStatus(player, 'active');
    const returned = await asPlayer(e2e.app.app, { email: player.email });
    expect((await claim(returned, rewardId)).status).toBe(200);
    expect(moneyEquals(await balanceOf(player.userId), moneyAdd(before, '2'))).toBe(true);
  });

  it('pays a BTC reward in BTC at the stored amount', async () => {
    const player = await eligiblePlayer('claim-btc');
    const rewardId = await insertReward(player.userId, { currency: 'BTC', amount: '0.001' });
    const before = await balanceOf(player.userId, 'BTC');

    const res = await claim(player.client, rewardId);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ currency: 'BTC' });
    expect(moneyEquals(await balanceOf(player.userId, 'BTC'), moneyAdd(before, '0.001'))).toBe(
      true,
    );
  });
});
