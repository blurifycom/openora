import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RgSectionSchema } from '@openora/core/compliance/contract';
import { auditLog } from '@openora/core/audit/schema';
import { DRIZZLE, loadExtensions } from '@openora/core/server';
import {
  asAdmin,
  bootE2e,
  closeE2e,
  flushAudit,
  newStaff,
  readJson,
  registerAndMaterializePlayer,
  registerEligiblePlayer,
  type E2e,
  type TestClient,
} from '../index.js';

const PASSWORD = 'correct-horse-battery-staple-1';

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

async function auditActionCount(e2e: E2e, action: string, resourceId: string) {
  const rows = await e2e.app.container
    .get(DRIZZLE)
    .db.select({ id: auditLog.id })
    .from(auditLog)
    .where(and(eq(auditLog.action, action), eq(auditLog.resourceId, resourceId)));
  return rows.length;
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

  it('lets exactly one of two lift calls at once through and refuses the other with 404', async () => {
    const { userId, playerId } = await registerEligiblePlayer(b.e2e, 'break');
    await startBreak(b.admin, userId);

    const lifts = await Promise.all(
      ['first', 'second'].map((reason) =>
        b.admin.post(`/compliance/players/${userId}/cooling-off/lift`, { reason }),
      ),
    );

    expect(lifts.map((res) => res.status).sort()).toEqual([200, 404]);
    expect(await coolingOff(b.admin, userId)).toBeNull();
    await flushAudit(b.e2e.app);
    expect(await auditActionCount(b.e2e, 'rg.cooling_off.lifted', playerId)).toBe(1);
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

  it('keeps a player who took the break signed out, with no lift on the audit trail', async () => {
    const email = `break-blocked-${randomUUID()}@example.test`;
    const player = await registerAndMaterializePlayer(b.e2e.app, { email, password: PASSWORD });
    const started = await player.client.post('/compliance/rg/cooling-off', {
      durationHours: 24,
      reason: 'player request',
    });
    expect(started.status, await started.clone().text()).toBe(200);

    const lifted = await lift(b.admin, player.userId);
    expect(lifted.status).toBe(409);

    const login = await b.e2e.app.app.request('/identity/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    expect(login.status).toBe(403);
    expect(await readJson(login)).toMatchObject({ data: { code: 'RG_BLOCKED' } });

    await flushAudit(b.e2e.app);
    expect(await auditActionCount(b.e2e, 'rg.cooling_off.lifted', player.playerId)).toBe(0);
  });

  it('refuses two lift calls at once with 409 each and the break stays', async () => {
    const { userId } = await registerEligiblePlayer(b.e2e, 'break');
    await startBreak(b.admin, userId);
    const before = await coolingOff(b.admin, userId);

    const lifts = await Promise.all(
      ['first', 'second'].map((reason) =>
        b.admin.post(`/compliance/players/${userId}/cooling-off/lift`, { reason }),
      ),
    );

    expect(lifts.map((res) => res.status)).toEqual([409, 409]);
    expect(await coolingOff(b.admin, userId)).toEqual(before);
  });

  it('refuses a lift from anyone without the manage-rg right, and the break stays', async () => {
    const { userId, client } = await registerEligiblePlayer(b.e2e, 'break');
    await startBreak(b.admin, userId);
    const before = await coolingOff(b.admin, userId);
    const readOnlyStaff = await newStaff(b.e2e.app, 'rg-readonly', 'customer-support-agent');

    const anonymous = await b.e2e.app.app.request(
      `/compliance/players/${userId}/cooling-off/lift`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reason: 'let me out' }),
      },
    );
    expect(anonymous.status).toBe(401);
    const own = await client.post(`/compliance/players/${userId}/cooling-off/lift`, {
      reason: 'let me out',
    });
    expect(own.status).toBe(401);
    const readOnly = await asAdmin(b.e2e.app.app, { email: readOnlyStaff.email }).then((c) =>
      c.post(`/compliance/players/${userId}/cooling-off/lift`, { reason: 'let me out' }),
    );
    expect(readOnly.status).toBe(403);

    expect(await coolingOff(b.admin, userId)).toEqual(before);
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
