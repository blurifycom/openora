import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { gamification } from '@openora/core/promo/contracts';
import {
  asAdmin,
  bootE2e,
  closeE2e,
  newPlayer,
  newStaff,
  type E2e,
  type TestClient,
} from '../index.js';

type LadderE2e = E2e & { admin: TestClient };

const LADDER_PATH = '/backoffice/promo/ranks';

let e2e: LadderE2e;

beforeAll(async () => {
  const booted = await bootE2e();
  try {
    e2e = { ...booted, admin: await asAdmin(booted.app.app) };
  } catch (err) {
    await closeE2e(booted);
    throw err;
  }
}, 120_000);

afterAll(() => closeE2e(e2e));

const tier = (over: Record<string, unknown> = {}) => ({
  key: 'bronze',
  name: 'Bronze',
  wagerThreshold: '0',
  rakebackPercent: '60',
  dailyBonus: null,
  weeklyBonus: null,
  monthlyBonus: '50',
  levelUpBonus: null,
  dailyBonusPercent: '40',
  ...over,
});

const netLossOf = ({
  dailyNetLossPercent,
  weeklyNetLossPercent,
  monthlyNetLossPercent,
}: gamification.RankTier) => ({
  dailyNetLossPercent,
  weeklyNetLossPercent,
  monthlyNetLossPercent,
});

describe('rank ladder net loss percents', () => {
  it('stores the net loss percents beside a full house edge share and reads them back', async () => {
    const saved = await e2e.admin.put(LADDER_PATH, {
      currency: 'USD',
      tiers: [
        tier({ dailyNetLossPercent: '1.5', monthlyNetLossPercent: '100' }),
        tier({ key: 'silver', name: 'Silver', wagerThreshold: '1000' }),
      ],
    });
    expect(saved.status).toBe(200);

    const read = gamification.RankLadderSchema.parse(
      await (await e2e.admin.get(LADDER_PATH)).json(),
    );
    expect(read.tiers.map(netLossOf)).toEqual([
      { dailyNetLossPercent: '1.50', weeklyNetLossPercent: null, monthlyNetLossPercent: '100.00' },
      { dailyNetLossPercent: null, weeklyNetLossPercent: null, monthlyNetLossPercent: null },
    ]);
  });

  it.each(['0', '100.01', '1.005', '-1'])('refuses a net loss percent of %s', async (percent) => {
    const before = await (await e2e.admin.get(LADDER_PATH)).json();
    const refused = await e2e.admin.put(LADDER_PATH, {
      currency: 'USD',
      tiers: [tier({ weeklyNetLossPercent: percent })],
    });
    expect(refused.status).toBe(400);
    expect(await (await e2e.admin.get(LADDER_PATH)).json()).toEqual(before);
  });
});

describe('rank ladder first threshold', () => {
  it('saves a ladder whose first tier starts above zero and leaves a new player unranked', async () => {
    const saved = await e2e.admin.put(LADDER_PATH, {
      currency: 'USD',
      tiers: [
        tier({ wagerThreshold: '100' }),
        tier({ key: 'silver', name: 'Silver', wagerThreshold: '1000' }),
      ],
    });
    expect(saved.status).toBe(200);
    const ladder = gamification.RankLadderSchema.parse(await saved.json());
    expect(ladder.tiers.map(({ wagerThreshold }) => Number(wagerThreshold))).toEqual([100, 1000]);

    const player = await newPlayer(e2e.app, 'rank-unranked-player');
    const rank = gamification.PlayerRankSchema.parse(
      await (await player.client.get('/promo/ranks')).json(),
    );
    expect(rank.tierId).toBeNull();
  });

  it('refuses a negative first threshold and keeps the ladder', async () => {
    const before = await (await e2e.admin.get(LADDER_PATH)).json();
    const refused = await e2e.admin.put(LADDER_PATH, {
      currency: 'USD',
      tiers: [tier({ wagerThreshold: '-1' })],
    });
    expect(refused.status).toBe(400);
    expect(await (await e2e.admin.get(LADDER_PATH)).json()).toEqual(before);
  });
});

describe('rank rewards list for the player wallet', () => {
  const REWARDS_PATH = '/backoffice/promo/ranks/rewards';

  it('refuses the rewards list to staff without bonus view and answers the admin', async () => {
    const player = await newPlayer(e2e.app, 'rank-rewards-player');
    const staff = await newStaff(e2e.app, 'rank-rewards-staff', 'payments-manager');
    const query = `${REWARDS_PATH}?userId=${player.userId}`;

    expect((await staff.client.get(query)).status).toBe(403);
    expect((await e2e.admin.get(query)).status).toBe(200);
  });
});
