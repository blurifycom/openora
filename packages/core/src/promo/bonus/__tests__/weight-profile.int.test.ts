import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCasinoLedger } from '../../../testing/casino-ledger-harness.js';
import { createTestDb, type TestDb } from '../../../testing/real-infra.js';
import { seedPlayerWithUser } from '../../../testing/seed-player.js';
import { promoGrant } from '../schema/index.js';
import { WagerWeightProfileNameTakenError, WeightService } from '../service/weight.service.js';

let db: TestDb;
let harness: ReturnType<typeof createCasinoLedger>;

beforeAll(async () => {
  db = await createTestDb();
  harness = createCasinoLedger(db);
});

afterAll(async () => db?.drop());

describe('wagering weight profiles', () => {
  it('refuses a second profile under a taken name and stores only the first', async () => {
    const weights = new WeightService(db.drizzle, harness.audit);
    const adminId = randomUUID();
    const name = randomUUID();
    await weights.create(adminId, { name });

    await expect(weights.create(adminId, { name })).rejects.toBeInstanceOf(
      WagerWeightProfileNameTakenError,
    );
    expect((await weights.list()).filter((profile) => profile.name === name)).toHaveLength(1);
  });

  it('leaves a granted bonus untouched and still grants on terms that name an archived profile', async () => {
    const weights = new WeightService(db.drizzle, harness.audit);
    const adminId = randomUUID();
    const { id: weightProfileId } = await weights.create(adminId, { name: randomUUID() });
    await weights.set(adminId, {
      id: weightProfileId,
      weights: [{ scope: 'default', scopeRef: null, contributionPercent: '100' }],
    });
    const grant = async () => {
      const {
        player: { userId },
      } = await seedPlayerWithUser(db);
      const outcome = await db.drizzle.db.transaction((tx) =>
        harness.grants.grant(tx, {
          userId,
          currency: 'USD',
          amount: '10',
          source: 'deposit',
          sourceRef: randomUUID(),
          actor: { type: 'system' },
          terms: { wageringMultiplier: '2', expiryDays: 30, weightProfileId },
        }),
      );
      if (!outcome.ok) {
        throw new Error('Grant refused: ' + outcome.reason);
      }
      return outcome.grantId;
    };
    const grantRow = (grantId: string) =>
      db.drizzle.db.select().from(promoGrant).where(eq(promoGrant.id, grantId));
    const earlier = await grant();
    const before = await grantRow(earlier);

    await weights.archive(adminId, weightProfileId);

    expect(await grantRow(earlier)).toEqual(before);
    expect(await grantRow(await grant())).toMatchObject([{ terms: { weightProfileId } }]);
  });
});
