import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCasinoLedger } from '../../../testing/casino-ledger-harness.js';
import { createTestDb, type TestDb } from '../../../testing/real-infra.js';
import { WagerWeightProfileNameTakenError } from '../service/weight/weight.errors.js';
import { createWeightProfile } from '../service/weight/create-weight-profile.js';
import { listWeightProfiles } from '../service/weight/list-weight-profiles.js';

let db: TestDb;
let harness: ReturnType<typeof createCasinoLedger>;

beforeAll(async () => {
  db = await createTestDb();
  harness = createCasinoLedger(db);
});

afterAll(async () => db?.drop());

describe('wagering weight profiles', () => {
  it('refuses a second profile under a taken name and stores only the first', async () => {
    const weights = { drizzle: db.drizzle, audit: harness.audit };
    const adminId = randomUUID();
    const name = randomUUID();
    await createWeightProfile(weights, adminId, { name });

    await expect(createWeightProfile(weights, adminId, { name })).rejects.toBeInstanceOf(
      WagerWeightProfileNameTakenError,
    );
    expect(
      (await listWeightProfiles(weights)).filter((profile) => profile.name === name),
    ).toHaveLength(1);
  });
});
