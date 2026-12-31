import { randomUUID } from 'node:crypto';
import { and, eq, like, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PromoOfferStatus } from '@openora/core/contracts';
import { DRIZZLE, type DrizzleTx } from '@openora/core/server';
import { auditLog } from '@openora/core/audit/schema';
import {
  PromoOfferSchema,
  WagerWeightProfileDetailSchema,
} from '@openora/core/promo/contracts/bonus';
import { promoOffer, promoWeightProfile } from '@openora/core/promo/schema/bonus';
import {
  asAdmin,
  bootE2e,
  closeE2e,
  flushAudit,
  newStaff,
  readJson,
  type E2e,
  type TestClient,
} from '../index.js';

const PROFILES_PATH = '/backoffice/promo/weight-profiles';
const OFFERS_PATH = '/backoffice/promo/offers';

let e2e: E2e;
let admin: TestClient;

beforeAll(async () => {
  e2e = await bootE2e();
  admin = await asAdmin(e2e.app.app);
}, 120_000);

afterAll(() => closeE2e(e2e));

const db = () => e2e.app.container.get(DRIZZLE).db;

const profileIn = async (res: Response) => WagerWeightProfileDetailSchema.parse(await res.json());

async function newProfile() {
  const res = await admin.post(PROFILES_PATH, { name: `profile-${randomUUID()}` });
  expect(res.status).toBe(200);
  return profileIn(res);
}

const archive = (id: string, client = admin) => client.post(`${PROFILES_PATH}/${id}/archive`);
const restore = (id: string, client = admin) => client.post(`${PROFILES_PATH}/${id}/restore`);

const weightsOf = (casinoPercent: string) => [
  { scope: 'product', scopeRef: 'casino', contributionPercent: casinoPercent },
  { scope: 'default', scopeRef: null, contributionPercent: '50' },
];

const setWeights = (id: string, casinoPercent: string) =>
  admin.put(`${PROFILES_PATH}/${id}/weights`, { weights: weightsOf(casinoPercent) });

const offerBody = (weightProfileId: string | undefined, status: PromoOfferStatus) => ({
  key: `offer-${randomUUID()}`,
  name: 'Weighted offer',
  status,
  currency: 'USD',
  matchPercent: '100',
  maxGrantAmount: '500',
  minDeposit: '10',
  terms: {
    wageringMultiplier: '1',
    expiryDays: 7,
    ...(weightProfileId ? { weightProfileId } : {}),
  },
});

const createOffer = (weightProfileId: string | undefined, status: PromoOfferStatus) =>
  admin.post(OFFERS_PATH, offerBody(weightProfileId, status));

async function newOffer(weightProfileId: string | undefined, status: PromoOfferStatus) {
  const res = await createOffer(weightProfileId, status);
  expect(res.status).toBe(200);
  return PromoOfferSchema.parse(await res.json());
}

const editOffer = (id: string, patch: object) => admin.patch(`${OFFERS_PATH}/${id}`, patch);

async function listedIds(includeArchived?: boolean) {
  const res = await (includeArchived === undefined
    ? admin.get(PROFILES_PATH)
    : admin.get(`${PROFILES_PATH}?includeArchived=${includeArchived}`));
  expect(res.status).toBe(200);
  return WagerWeightProfileDetailSchema.array()
    .parse(await res.json())
    .map(({ id }) => id);
}

async function profileAudit(id: string) {
  await flushAudit(e2e.app);
  return db()
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.resourceId, id), like(auditLog.action, 'promo.weight_profile.%')))
    .orderBy(auditLog.createdAt);
}

async function expectConflict(res: Response, message: RegExp) {
  expect(res.status).toBe(409);
  expect((await readJson(res)).message).toMatch(message);
}

async function whileHolding(
  lock: (tx: DrizzleTx) => Promise<unknown>,
  request: () => Promise<Response>,
  strength: string,
) {
  const pending: Promise<Response>[] = [];
  await db().transaction(async (tx) => {
    await lock(tx);
    pending.push(request());
    await vi.waitFor(
      async () => {
        const { rows } = await db().execute<{ waiting: number }>(
          sql`select count(*)::int as waiting from pg_stat_activity
              where datname = current_database()
                and wait_event_type = 'Lock'
                and query ilike ${`%from "promo_weight_profile"%for ${strength}%`}`,
        );
        expect(rows[0]?.waiting).toBe(1);
      },
      { timeout: 10_000, interval: 20 },
    );
  });
  const [res] = await Promise.all(pending);
  if (!res) {
    throw new Error('the request never started');
  }
  return res;
}

describe('archiving a weight profile', () => {
  it('hides it from the default list, restores it unchanged, and audits each change once', async () => {
    const { id } = await newProfile();
    const saved = await profileIn(await setWeights(id, '100'));

    const archivedRes = await archive(id);
    expect(archivedRes.status).toBe(200);
    const archived = await profileIn(archivedRes);
    expect(archived).toEqual({
      ...saved,
      archivedAt: expect.any(String),
      updatedAt: expect.any(String),
    });
    expect((await profileIn(await archive(id))).archivedAt).toBe(archived.archivedAt);

    expect(await listedIds()).not.toContain(id);
    expect(await listedIds(false)).not.toContain(id);
    expect(await listedIds(true)).toContain(id);

    const restoredRes = await restore(id);
    expect(restoredRes.status).toBe(200);
    expect(await profileIn(restoredRes)).toEqual({ ...saved, updatedAt: expect.any(String) });
    expect((await restore(id)).status).toBe(200);
    expect(await listedIds()).toContain(id);

    const changes = (await profileAudit(id)).slice(2);
    expect(changes).toMatchObject([
      {
        action: 'promo.weight_profile.archived',
        actorType: 'admin',
        actorId: expect.any(String),
        resourceType: 'promo_weight_profile',
        before: { archivedAt: null },
        after: { archivedAt: archived.archivedAt },
      },
      {
        action: 'promo.weight_profile.restored',
        before: { archivedAt: archived.archivedAt },
        after: { archivedAt: null },
      },
    ]);
    expect(changes).toHaveLength(2);
  });

  it('refuses the default profile', async () => {
    const [fallback] = await db()
      .select({ id: promoWeightProfile.id })
      .from(promoWeightProfile)
      .where(eq(promoWeightProfile.name, 'default'));
    if (!fallback) {
      throw new Error('the default profile is not seeded');
    }

    await expectConflict(await archive(fallback.id), /default/);

    expect(await listedIds()).toContain(fallback.id);
  });

  it.each(['draft', 'active', 'paused'] as const)(
    'refuses a profile a %s offer uses, until that offer is archived',
    async (status) => {
      const { id } = await newProfile();
      const offer = await newOffer(id.toUpperCase(), status);

      await expectConflict(await archive(id), /offer uses/);
      expect(await profileAudit(id)).toHaveLength(1);

      expect((await editOffer(offer.id, { status: 'archived' })).status).toBe(200);
      expect((await archive(id)).status).toBe(200);
    },
  );

  it('refuses new weights while archived, and takes them again once restored', async () => {
    const { id } = await newProfile();
    expect((await setWeights(id, '100')).status).toBe(200);
    const archived = await profileIn(await archive(id));
    const audited = await profileAudit(id);

    await expectConflict(await setWeights(id, '10'), /read-only/);

    expect(await profileIn(await archive(id))).toEqual(archived);
    expect(await profileAudit(id)).toEqual(audited);

    const restored = await profileIn(await restore(id));
    const saved = await profileIn(await setWeights(id, '10'));
    expect(saved.version).toBe(restored.version + 1);
    expect(saved.weights).toHaveLength(2);
    expect(saved.weights).toContainEqual(
      expect.objectContaining({ scopeRef: 'casino', contributionPercent: '10.00' }),
    );
  });

  it('keeps the name of an archived profile taken', async () => {
    const { id, name } = await newProfile();
    expect((await archive(id)).status).toBe(200);

    expect((await admin.post(PROFILES_PATH, { name })).status).toBe(409);
  });

  it('answers 404 for an unknown profile', async () => {
    expect((await archive(randomUUID())).status).toBe(404);
    expect((await restore(randomUUID())).status).toBe(404);
  });

  it('refuses staff who can only view bonuses', async () => {
    const { client } = await newStaff(e2e.app, 'weight-profile-viewer', 'admin');
    const open = await newProfile();
    const archived = await newProfile();
    expect((await archive(archived.id)).status).toBe(200);

    expect((await archive(open.id, client)).status).toBe(403);
    expect((await restore(archived.id, client)).status).toBe(403);

    const listed = await listedIds();
    expect(listed).toContain(open.id);
    expect(listed).not.toContain(archived.id);
  });
});

describe('choosing an archived weight profile for an offer', () => {
  it.each(['draft', 'active', 'paused'] as const)(
    'refuses it on a new %s offer and on reviving an archived one',
    async (status) => {
      const { id } = await newProfile();
      expect((await archive(id)).status).toBe(200);
      const retired = await newOffer(id, 'archived');

      await expectConflict(await createOffer(id, status), /archived wagering weight profile/);
      await expectConflict(
        await editOffer(retired.id, { status }),
        /archived wagering weight profile/,
      );

      expect((await editOffer(retired.id, { name: 'Renamed' })).status).toBe(200);
      expect((await restore(id)).status).toBe(200);
      expect((await editOffer(retired.id, { status })).status).toBe(200);
    },
  );

  it('refuses switching a live offer to it, and allows reviving with another profile', async () => {
    const { id } = await newProfile();
    expect((await archive(id)).status).toBe(200);
    const live = await newOffer(undefined, 'active');
    const retired = await newOffer(id, 'archived');

    await expectConflict(
      await editOffer(live.id, { terms: offerBody(id, 'active').terms }),
      /archived wagering weight profile/,
    );

    const revived = await editOffer(retired.id, {
      status: 'active',
      terms: offerBody(undefined, 'active').terms,
    });
    expect(revived.status).toBe(200);
  });
});

describe('an archive racing a weight edit', () => {
  it('refuses the edit when the archive commits first', async () => {
    const { id, version } = await newProfile();

    const res = await whileHolding(
      (tx) =>
        tx
          .update(promoWeightProfile)
          .set({ archivedAt: new Date() })
          .where(eq(promoWeightProfile.id, id)),
      () => setWeights(id, '10'),
      'update',
    );

    await expectConflict(res, /read-only/);
    expect(await profileIn(await archive(id))).toMatchObject({ version, weights: [] });
  });
});

describe('an archive racing an offer', () => {
  it('refuses the archive when the offer commits first', async () => {
    const { id } = await newProfile();

    const res = await whileHolding(
      async (tx) => {
        await tx
          .select({ id: promoWeightProfile.id })
          .from(promoWeightProfile)
          .where(eq(promoWeightProfile.id, id))
          .for('share');
        await tx
          .insert(promoOffer)
          .values({ ...offerBody(id, 'active'), rules: { firstDepositOnly: false } });
      },
      () => archive(id),
      'update',
    );

    await expectConflict(res, /offer uses/);
  });

  it('refuses the offer when the archive commits first', async () => {
    const { id } = await newProfile();

    const res = await whileHolding(
      (tx) =>
        tx
          .update(promoWeightProfile)
          .set({ archivedAt: new Date() })
          .where(eq(promoWeightProfile.id, id)),
      () => createOffer(id, 'active'),
      'share',
    );

    await expectConflict(res, /archived wagering weight profile/);
  });
});
