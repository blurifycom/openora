import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { WAGER_TRACKING } from '@openora/core/contracts';
import { gamification } from '@openora/core/promo/contracts';
import {
  promoRankChallengeClaim,
  promoRankChallengeTier,
  promoRankChallengeWager,
} from '@openora/core/promo/schema/gamification';
import { DRIZZLE } from '@openora/core/server';
import {
  asAdmin,
  bootE2e,
  closeE2e,
  registerAndMaterializePlayer,
  uniqueUsername,
  type E2e,
  type TestClient,
} from '../index.js';

type LadderE2e = E2e & { admin: TestClient };
type LadderTier = gamification.RankChallengeAdminLadder['tiers'][number];

const LADDER_PATH = '/backoffice/promo/rank-challenge';
const CURRENCY = 'USD';
const CROSSING_STAKE = '150';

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

beforeEach(async () => {
  const { db } = e2e.app.container.get(DRIZZLE);
  await db.delete(promoRankChallengeClaim);
  await db.delete(promoRankChallengeWager);
  await db.delete(promoRankChallengeTier);
});

async function parsed<T>(res: Response, schema: z.ZodType<T>): Promise<T> {
  if (res.status !== 200) {
    throw new Error(`request failed (${res.status}): ${await res.text()}`);
  }
  return schema.parse(await res.json());
}

const ladder = async () =>
  parsed(await e2e.admin.get(LADDER_PATH), gamification.RankChallengeAdminLadderSchema);

const claimsAt = async (path: string) =>
  parsed(await e2e.admin.get(path), z.array(gamification.RankChallengeClaimSchema));

const submitted = (tier: LadderTier, over: Partial<LadderTier> = {}) => ({
  id: tier.id,
  key: tier.key,
  name: tier.name,
  position: tier.position,
  wagerThreshold: tier.wagerThreshold,
  cashAmount: tier.cashAmount,
  physicalItem: tier.physicalItem,
  ...over,
});

async function seedClaimedLadder() {
  const empty = await ladder();
  const seeded = await parsed(
    await e2e.admin.put(LADDER_PATH, {
      version: empty.version,
      currency: CURRENCY,
      tiers: [
        {
          key: 'bronze',
          name: 'Bronze',
          position: 0,
          wagerThreshold: '100',
          cashAmount: '10',
          physicalItem: 'Hoodie',
        },
        {
          key: 'silver',
          name: 'Silver',
          position: 1,
          wagerThreshold: '1000',
          cashAmount: null,
          physicalItem: 'Headphones',
        },
      ],
    }),
    gamification.RankChallengeAdminLadderSchema,
  );
  const { userId } = await registerAndMaterializePlayer(e2e.app, {
    email: `${uniqueUsername('ladder')}@example.test`,
  });
  const wagerTracking = e2e.app.container.get(WAGER_TRACKING);
  await e2e.app.container.get(DRIZZLE).db.transaction((tx) =>
    wagerTracking.recordWager(tx, {
      userId,
      currency: CURRENCY,
      amount: CROSSING_STAKE,
      weightedAmount: CROSSING_STAKE,
      realAmount: CROSSING_STAKE,
      context: { provider: 'e2e-provider', product: 'casino' },
    }),
  );
  const [bronze, silver] = seeded.tiers;
  if (!bronze || !silver) {
    throw new Error('seedClaimedLadder: the ladder did not keep both tiers');
  }
  return { ladder: await ladder(), bronze, silver, winner: userId };
}

describe('saving the rank challenge ladder over a claimed tier', () => {
  it('refuses to remove a claimed tier, keeps the ladder, and keeps the claim listed', async () => {
    const seeded = await seedClaimedLadder();
    expect(seeded.ladder.tiers.map((t) => [t.key, t.winnerUserId])).toEqual([
      ['bronze', seeded.winner],
      ['silver', null],
    ]);

    const res = await e2e.admin.put(LADDER_PATH, {
      version: seeded.ladder.version,
      currency: CURRENCY,
      tiers: [submitted(seeded.silver, { position: 0 })],
    });

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      code: 'CONFLICT',
      data: {
        reason: gamification.RankChallengeLadderErrorReasonSchema.enum.tier_claimed,
        tierKeys: ['bronze'],
      },
    });
    expect(await ladder()).toEqual(seeded.ladder);
    const winnerClaim = { tierKey: 'bronze', userId: seeded.winner, physicalItem: 'Hoodie' };
    expect(await claimsAt(`${LADDER_PATH}/claims`)).toMatchObject([winnerClaim]);
    expect(await claimsAt(`${LADDER_PATH}/fulfilment`)).toMatchObject([winnerClaim]);
  });

  it('still saves an edit and a reorder of the claimed tier', async () => {
    const { ladder: current, bronze, silver, winner } = await seedClaimedLadder();

    const saved = await parsed(
      await e2e.admin.put(LADDER_PATH, {
        version: current.version,
        currency: CURRENCY,
        tiers: [
          submitted(bronze, { position: 2, name: 'Bronze renamed' }),
          submitted(silver, { position: 0 }),
        ],
      }),
      gamification.RankChallengeAdminLadderSchema,
    );

    expect(saved.tiers.map((t) => [t.key, t.name, t.position, t.winnerUserId])).toEqual([
      ['silver', 'Silver', 0, null],
      ['bronze', 'Bronze renamed', 2, winner],
    ]);
  });

  it('removes an open tier from the admin ladder and from the public ladder', async () => {
    const empty = await ladder();
    const saved = await parsed(
      await e2e.admin.put(LADDER_PATH, {
        version: empty.version,
        currency: CURRENCY,
        tiers: [
          {
            key: 'bronze',
            name: 'Bronze',
            position: 0,
            wagerThreshold: '100',
            cashAmount: '10',
            physicalItem: null,
          },
          {
            key: 'silver',
            name: 'Silver',
            position: 1,
            wagerThreshold: '1000',
            cashAmount: '20',
            physicalItem: null,
          },
        ],
      }),
      gamification.RankChallengeAdminLadderSchema,
    );
    const bronze = saved.tiers.find((t) => t.key === 'bronze');
    if (!bronze) {
      throw new Error('the ladder did not keep bronze');
    }

    const res = await e2e.admin.put(LADDER_PATH, {
      version: saved.version,
      currency: CURRENCY,
      tiers: [submitted(bronze)],
    });

    expect(res.status).toBe(200);
    expect((await ladder()).tiers.map((t) => t.key)).toEqual(['bronze']);
    const publicLadder = gamification.RankChallengeLadderSchema.parse(
      await (await e2e.app.app.request('/promo/rank-challenge/ladder')).json(),
    );
    expect(publicLadder.tiers.map((t) => t.key)).toEqual(['bronze']);
  });

  it('refuses a currency change once a tier is claimed', async () => {
    const { ladder: current, bronze, silver } = await seedClaimedLadder();

    const res = await e2e.admin.put(LADDER_PATH, {
      version: current.version,
      currency: 'EUR',
      tiers: [submitted(bronze), submitted(silver)],
    });

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      code: 'CONFLICT',
      data: { reason: gamification.RankChallengeLadderErrorReasonSchema.enum.currency_held },
    });
    expect(await ladder()).toEqual(current);
  });
});
