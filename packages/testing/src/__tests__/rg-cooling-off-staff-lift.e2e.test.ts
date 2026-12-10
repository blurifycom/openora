import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RgSectionSchema } from '@openora/core/compliance/contract';
import { loadExtensions } from '@openora/core/server';
import { asAdmin, bootE2e, closeE2e, registerEligiblePlayer, type TestClient } from '../index.js';

const noStaffLift = {
  id: 'testing-rg-staff-lift-config',
  path: fileURLToPath(new URL('../test-rg-staff-lift-config-plugin.ts', import.meta.url)),
};

async function boot(staffLiftOff: boolean) {
  const e2e = await bootE2e(
    staffLiftOff ? { plugins: [...(await loadExtensions()), noStaffLift] } : {},
  );
  return { e2e, admin: await asAdmin(e2e.app.app) };
}

type Booted = Awaited<ReturnType<typeof boot>>;

async function startBreak(admin: TestClient, userId: string, durationHours = 24) {
  const res = await admin.post(`/compliance/players/${userId}/cooling-off`, {
    durationHours,
    reason: 'player request',
  });
  expect(res.status, await res.clone().text()).toBe(200);
}

async function coolingOff(admin: TestClient, userId: string) {
  const res = await admin.get(`/compliance/players/${userId}/rg`);
  expect(res.status, await res.clone().text()).toBe(200);
  return RgSectionSchema.parse(await res.json()).coolingOff;
}

const lift = (admin: TestClient, userId: string) =>
  admin.post(`/compliance/players/${userId}/cooling-off/lift`, { reason: 'support request' });

describe('a cooling-off when staff may lift it (default)', () => {
  let b: Booted;
  beforeAll(async () => {
    b = await boot(false);
  }, 120_000);
  afterAll(() => closeE2e(b.e2e));

  it('ends at once when staff lift it', async () => {
    const { userId } = await registerEligiblePlayer(b.e2e, 'break');
    await startBreak(b.admin, userId);

    const res = await lift(b.admin, userId);
    expect(res.status, await res.clone().text()).toBe(200);

    expect(await coolingOff(b.admin, userId)).toBeNull();
  });
});

describe('a cooling-off when staffCanLiftCoolingOff is false', () => {
  let b: Booted;
  beforeAll(async () => {
    b = await boot(true);
  }, 120_000);
  afterAll(() => closeE2e(b.e2e));

  it('refuses a staff lift with 409 and the break stays', async () => {
    const { userId } = await registerEligiblePlayer(b.e2e, 'break');
    await startBreak(b.admin, userId);
    const before = await coolingOff(b.admin, userId);

    const res = await lift(b.admin, userId);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'CONFLICT' });

    expect(await coolingOff(b.admin, userId)).toEqual(before);
    expect(before?.status).toBe('active');
  });

  it('cannot be replaced by a shorter one, so its end date cannot move', async () => {
    const { userId } = await registerEligiblePlayer(b.e2e, 'break');
    await startBreak(b.admin, userId, 168);
    const before = await coolingOff(b.admin, userId);

    const again = await b.admin.post(`/compliance/players/${userId}/cooling-off`, {
      durationHours: 24,
      reason: 'shorter',
    });
    expect(again.status).toBe(409);

    expect(await coolingOff(b.admin, userId)).toEqual(before);
  });
});
