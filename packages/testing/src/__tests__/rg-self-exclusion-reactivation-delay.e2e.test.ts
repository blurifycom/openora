import { fileURLToPath } from 'node:url';
import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RgSectionSchema } from '@openora/core/compliance/contract';
import { rgExclusion } from '@openora/core/compliance/schema';
import { DRIZZLE, eventOutbox, loadExtensions } from '@openora/core/server';
import { asAdmin, bootE2e, closeE2e, registerEligiblePlayer, type TestClient } from '../index.js';

const noReactivationDelay = {
  id: 'testing-rg-reactivation-delay-config',
  path: fileURLToPath(new URL('../test-rg-reactivation-delay-config-plugin.ts', import.meta.url)),
};

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

async function boot(delayOff: boolean) {
  const e2e = await bootE2e(
    delayOff ? { plugins: [...(await loadExtensions()), noReactivationDelay] } : {},
  );
  return { e2e, admin: await asAdmin(e2e.app.app) };
}

type Booted = Awaited<ReturnType<typeof boot>>;

const db = (b: Booted) => b.e2e.app.container.get(DRIZZLE).db;

async function rgSection(admin: TestClient, userId: string) {
  const res = await admin.get(`/compliance/players/${userId}/rg`);
  expect(res.status, await res.clone().text()).toBe(200);
  return RgSectionSchema.parse(await res.json());
}

async function selfExclude(b: Booted, isPermanent = false) {
  const { userId } = await registerEligiblePlayer(b.e2e, 'excluded');
  const res = await b.admin.post(`/compliance/players/${userId}/self-exclusion`, {
    isPermanent,
    ...(isPermanent ? {} : { durationMonths: 6 }),
    reason: 'player request',
    confirm: true,
  });
  expect(res.status, await res.clone().text()).toBe(200);
  return userId;
}

async function endedAgo(b: Booted, userId: string, ms: number) {
  const expiresAt = new Date(Date.now() - ms);
  await db(b)
    .update(rgExclusion)
    .set({ startsAt: new Date(expiresAt.getTime() - 180 * 24 * HOUR_MS), expiresAt })
    .where(and(eq(rgExclusion.userId, userId), eq(rgExclusion.kind, 'self_exclusion')));
  return expiresAt;
}

const lift = (admin: TestClient, userId: string) =>
  admin.post(`/compliance/players/${userId}/self-exclusion/lift`, {
    reason: 'support request',
    confirm: true,
  });

const liftedEvents = (b: Booted, userId: string) =>
  db(b)
    .select()
    .from(eventOutbox)
    .where(
      and(
        eq(eventOutbox.topic, 'rg.self_exclusion.lifted'),
        sql`${eventOutbox.payload}->>'userId' = ${userId}`,
      ),
    );

const WAIT_REFUSAL = /reactivation wait/;
const PERMANENT_REFUSAL = /permanent self-exclusion cannot be lifted/;

async function expectRefused(b: Booted, userId: string, reason: RegExp) {
  const res = await lift(b.admin, userId);
  expect(res.status).toBe(409);
  expect(await res.json()).toMatchObject({
    code: 'CONFLICT',
    message: expect.stringMatching(reason),
  });
  expect((await rgSection(b.admin, userId)).selfExclusion?.status).toBe('active');
  expect(await liftedEvents(b, userId)).toHaveLength(0);
}

describe('a self-exclusion with the default 24 h reactivation wait', () => {
  let b: Booted;
  beforeAll(async () => {
    b = await boot(false);
  }, 120_000);
  afterAll(() => closeE2e(b.e2e));

  it('refuses a lift before the exclusion ends', async () => {
    const userId = await selfExclude(b);
    await expectRefused(b, userId, WAIT_REFUSAL);
  });

  it('refuses a lift 23h59m after the exclusion ends and writes nothing', async () => {
    const userId = await selfExclude(b);
    await endedAgo(b, userId, 23 * HOUR_MS + 59 * MINUTE_MS);
    await expectRefused(b, userId, WAIT_REFUSAL);
  });

  it('lifts once 24 h have passed since the exclusion ended', async () => {
    const userId = await selfExclude(b);
    await endedAgo(b, userId, 24 * HOUR_MS);

    const res = await lift(b.admin, userId);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'lifted' });

    expect((await rgSection(b.admin, userId)).selfExclusion).toBeNull();
    expect(await liftedEvents(b, userId)).toHaveLength(1);
  });

  it('still refuses to lift a permanent self-exclusion', async () => {
    const userId = await selfExclude(b, true);
    await expectRefused(b, userId, PERMANENT_REFUSAL);
  });

  it('reports reactivatableAt as the end plus 24 h on a fixed-term self-exclusion', async () => {
    const userId = await selfExclude(b);
    const expiresAt = await endedAgo(b, userId, HOUR_MS);

    const { selfExclusion } = await rgSection(b.admin, userId);
    expect(selfExclusion?.expiresAt).toBe(expiresAt.toISOString());
    expect(selfExclusion?.reactivatableAt).toBe(
      new Date(expiresAt.getTime() + 24 * HOUR_MS).toISOString(),
    );
  });

  it('reports no reactivatableAt on a permanent self-exclusion or a cooling-off', async () => {
    const userId = await selfExclude(b, true);
    expect((await rgSection(b.admin, userId)).selfExclusion?.reactivatableAt).toBeNull();

    const { userId: breakId } = await registerEligiblePlayer(b.e2e, 'break');
    const res = await b.admin.post(`/compliance/players/${breakId}/cooling-off`, {
      durationHours: 24,
      reason: 'player request',
    });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toMatchObject({ reactivatableAt: null });
    expect((await rgSection(b.admin, breakId)).coolingOff?.reactivatableAt).toBeNull();
  });

  it('still parses a section from a server that does not send reactivatableAt', async () => {
    const userId = await selfExclude(b);
    const current = await rgSection(b.admin, userId);
    const fromOlderServer = {
      ...current,
      selfExclusion: Object.fromEntries(
        Object.entries(current.selfExclusion ?? {}).filter(([key]) => key !== 'reactivatableAt'),
      ),
    };

    const parsed = RgSectionSchema.parse(fromOlderServer);
    expect(parsed.selfExclusion?.status).toBe('active');
    expect(parsed.selfExclusion?.reactivatableAt).toBeUndefined();
  });
});

describe('a self-exclusion when selfExclusionReactivationDelayHours is 0', () => {
  let b: Booted;
  beforeAll(async () => {
    b = await boot(true);
  }, 120_000);
  afterAll(() => closeE2e(b.e2e));

  it('still refuses a lift before the exclusion ends', async () => {
    const userId = await selfExclude(b);
    await expectRefused(b, userId, WAIT_REFUSAL);
  });

  it('lifts as soon as the exclusion ends and reports reactivatableAt as the end', async () => {
    const userId = await selfExclude(b);
    const expiresAt = await endedAgo(b, userId, MINUTE_MS);
    expect((await rgSection(b.admin, userId)).selfExclusion?.reactivatableAt).toBe(
      expiresAt.toISOString(),
    );

    const res = await lift(b.admin, userId);
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await liftedEvents(b, userId)).toHaveLength(1);
  });
});
