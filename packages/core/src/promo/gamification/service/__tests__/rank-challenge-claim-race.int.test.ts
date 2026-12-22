import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { asc } from 'drizzle-orm';
import type {
  ExchangeRateReader,
  IdentityReader,
  LeaderboardName,
  Uuid,
  WagerTrackingArgs,
} from '@openora/core/contracts';
import { migrate as migrateServer } from '@openora/core/server/migrate';
import {
  createTestDb,
  mock,
  recordingAuditWriter,
  waitForAdvisoryLockWaiter,
  type TestDb,
} from '@openora/core/testing';
import { migrate } from '../../migrate.js';
import {
  promoRankChallengeClaim,
  promoRankChallengeTier,
  promoRankChallengeWager,
} from '../../schema/index.js';
import { RankChallengeLadderTierClaimedError } from '../rank-challenge/rank-challenge.errors.js';
import { getAdminRankChallengeLadder } from '../rank-challenge/get-admin-rank-challenge-ladder.js';
import { setRankChallengeLadder } from '../rank-challenge/set-rank-challenge-ladder.js';
import { listRankChallengeClaims } from '../rank-challenge/list-rank-challenge-claims.js';
import { recordChallengeWager } from '../rank-challenge/record-challenge-wager.js';

const CURRENCY = 'USD';
const FIRST_TIER = { key: 'bronze', name: 'Bronze', position: 0, wagerThreshold: '100' };
const SECOND_TIER = { key: 'silver', name: 'Silver', position: 1, wagerThreshold: '1000' };
const CROSSING_STAKE = '150';

let db: TestDb;

beforeEach(async () => {
  db = await createTestDb([migrateServer, migrate]);
});

afterEach(async () => {
  await db.drop();
});

type Gate = { open: () => void; passed: Promise<void> };

function gate(): Gate {
  let open = () => {};
  const passed = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, passed };
}

const identity = mock<IdentityReader>({
  getLeaderboardNames: async (ids: readonly Uuid[]) =>
    new Map<Uuid, LeaderboardName>(
      ids.map((id) => [id, { username: `player-${id.slice(0, 8)}`, hideUsername: false }]),
    ),
});

const sameCurrencyOnly: ExchangeRateReader = {
  getRate: async () => null,
  convert: async () => null,
};

const silentLogger = { warn: () => {} };

type AdminPause = { reached: Gate; commit: Gate };

function services(adminPause: AdminPause | null = null) {
  const audit = recordingAuditWriter(async () => {
    if (adminPause) {
      adminPause.reached.open();
      await adminPause.commit.passed;
    }
  });
  return {
    audit,
    player: { drizzle: db.drizzle, rates: sameCurrencyOnly, logger: silentLogger, identity },
    admin: { drizzle: db.drizzle, audit, identity },
  };
}

async function seedLadder() {
  const { admin } = services();
  const empty = await getAdminRankChallengeLadder(admin);
  const ladder = await setRankChallengeLadder(admin, randomUUID(), {
    version: empty.version,
    currency: CURRENCY,
    tiers: [
      { ...FIRST_TIER, cashAmount: '10', physicalItem: null },
      { ...SECOND_TIER, cashAmount: null, physicalItem: 'Headphones' },
    ],
  });
  const [first, second] = ladder.tiers;
  if (!first || !second) {
    throw new Error('seedLadder: the ladder did not keep both tiers');
  }
  return { version: ladder.version, first, second };
}

const wagerOf = (userId: Uuid): WagerTrackingArgs => ({
  userId,
  currency: CURRENCY,
  amount: CROSSING_STAKE,
  weightedAmount: CROSSING_STAKE,
  realAmount: CROSSING_STAKE,
  context: { provider: 'test-provider', product: 'casino' },
});

const tiers = () =>
  db.drizzle.db
    .select({ id: promoRankChallengeTier.id, key: promoRankChallengeTier.key })
    .from(promoRankChallengeTier)
    .orderBy(asc(promoRankChallengeTier.position));

const claims = () =>
  db.drizzle.db
    .select({
      tierId: promoRankChallengeClaim.tierId,
      userId: promoRankChallengeClaim.userId,
      cashAmount: promoRankChallengeClaim.cashAmount,
    })
    .from(promoRankChallengeClaim);

const wagered = () =>
  db.drizzle.db
    .select({
      userId: promoRankChallengeWager.userId,
      lifetimeWagered: promoRankChallengeWager.lifetimeWagered,
    })
    .from(promoRankChallengeWager);

describe('a ladder save racing a wager that claims the tier the save removes', () => {
  it('refuses the save when the claim commits first, and the claimed tier stays', async () => {
    const seeded = await seedLadder();
    const { audit, player, admin } = services();
    const userId = randomUUID();

    const claimed = gate();
    const wagerCommit = gate();
    const wagering = db.drizzle.db.transaction(async (tx) => {
      await recordChallengeWager(player, tx, wagerOf(userId));
      claimed.open();
      await wagerCommit.passed;
    });
    await claimed.passed;

    const saving = setRankChallengeLadder(admin, randomUUID(), {
      version: seeded.version,
      currency: CURRENCY,
      tiers: [seeded.second],
    });
    const refused = expect(saving).rejects.toBeInstanceOf(RankChallengeLadderTierClaimedError);
    await waitForAdvisoryLockWaiter(db);
    wagerCommit.open();
    await wagering;

    await refused;
    expect(await tiers()).toEqual([
      { id: seeded.first.id, key: FIRST_TIER.key },
      { id: seeded.second.id, key: SECOND_TIER.key },
    ]);
    expect(await claims()).toEqual([
      { tierId: seeded.first.id, userId, cashAmount: '10.000000000000000000' },
    ]);
    expect((await listRankChallengeClaims(admin)).map((c) => c.tierKey)).toEqual([FIRST_TIER.key]);
    expect(audit.entries).toEqual([]);
  });

  it('claims nothing when the save removing the tier commits first, and the wager commits', async () => {
    const seeded = await seedLadder();
    const adminPause = { reached: gate(), commit: gate() };
    const { audit, player, admin } = services(adminPause);
    const userId = randomUUID();

    const saving = setRankChallengeLadder(admin, randomUUID(), {
      version: seeded.version,
      currency: CURRENCY,
      tiers: [seeded.second],
    });
    await adminPause.reached.passed;

    const wagering = db.drizzle.db.transaction((tx) =>
      recordChallengeWager(player, tx, wagerOf(userId)),
    );
    await waitForAdvisoryLockWaiter(db);
    adminPause.commit.open();

    await saving;
    await wagering;
    expect(await tiers()).toEqual([{ id: seeded.second.id, key: SECOND_TIER.key }]);
    expect(await claims()).toEqual([]);
    expect(await wagered()).toEqual([{ userId, lifetimeWagered: '150.000000000000000000' }]);
    expect(audit.entries).toHaveLength(1);
  });
});

describe('a ladder save that edits a tier while a wager waits to claim it', () => {
  it.each([
    {
      edit: 're-prices the tier',
      change: { cashAmount: '25' },
      claimed: [{ cashAmount: '25.000000000000000000' }],
    },
    {
      edit: 'raises the threshold past the stake',
      change: { wagerThreshold: '500' },
      claimed: [],
    },
  ])('claims what the saved tier carries when the save $edit', async ({ change, claimed }) => {
    const seeded = await seedLadder();
    const adminPause = { reached: gate(), commit: gate() };
    const { player, admin } = services(adminPause);
    const userId = randomUUID();

    const saving = setRankChallengeLadder(admin, randomUUID(), {
      version: seeded.version,
      currency: CURRENCY,
      tiers: [{ ...seeded.first, ...change }, seeded.second],
    });
    await adminPause.reached.passed;

    const wagering = db.drizzle.db.transaction((tx) =>
      recordChallengeWager(player, tx, wagerOf(userId)),
    );
    await waitForAdvisoryLockWaiter(db);
    adminPause.commit.open();

    await saving;
    await wagering;
    expect((await claims()).map(({ cashAmount }) => ({ cashAmount }))).toEqual(claimed);
  });
});
