import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DRIZZLE } from '@openora/core/server';
import { rgExclusion } from '@openora/core/compliance/schema';
import { user } from '@openora/core/pam/schema/identity';
import {
  asAdmin,
  bootE2e,
  closeE2e,
  newPlayer,
  readJson,
  type E2e,
  type TestClient,
} from '../index.js';

let e2e: E2e;
let admin: TestClient;

beforeAll(async () => {
  e2e = await bootE2e();
  admin = await asAdmin(e2e.app.app);
});

afterAll(async () => {
  await closeE2e(e2e);
});

const signIn = (email: string) =>
  e2e.app.app.request('/identity/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'password1234' }),
  });

describe('self-exclusion and break', () => {
  it('ends the sessions of a player who excludes themselves', async () => {
    const player = await newPlayer(e2e.app, 'rg-self-exclusion');
    expect((await player.client.get('/profile')).status).toBe(200);

    const excluded = await player.client.post('/compliance/rg/self-exclusion', {
      isPermanent: false,
      durationMonths: 6,
      confirm: true,
    });
    expect(excluded.status).toBe(200);
    expect(((await readJson(excluded)) as { kind: string }).kind).toBe('self_exclusion');

    expect((await player.client.get('/profile')).status).toBe(401);
    expect((await player.client.get('/wallet/balances')).status).toBe(401);
  });

  it('keeps a break until it expires on its own and nobody but staff can shorten it', async () => {
    const player = await newPlayer(e2e.app, 'rg-break');
    const started = await player.client.post('/compliance/rg/cooling-off', { durationHours: 720 });
    expect(started.status).toBe(200);
    const { expiresAt } = (await readJson(started)) as { expiresAt: string };

    const blocked = await signIn(player.email);
    expect(blocked.status).toBe(403);
    expect(((await readJson(blocked)) as { data: { code: string } }).data.code).toBe('RG_BLOCKED');

    const shorten = await player.client.del('/compliance/rg/cooling-off');
    expect(shorten.status).toBeGreaterThanOrEqual(400);
    expect(shorten.status).toBeLessThan(500);
    const liftBody = { userId: player.userId, reason: 'player tries to end own break' };
    const bystander = await newPlayer(e2e.app, 'rg-break-bystander');
    const lift = await bystander.client.post(
      `/compliance/players/${player.userId}/cooling-off/lift`,
      liftBody,
    );
    expect(lift.status).toBe(403);
    const ownLift = await player.client.post(
      `/compliance/players/${player.userId}/cooling-off/lift`,
      liftBody,
    );
    expect(ownLift.status).toBe(401);

    const section = await admin.get(`/compliance/players/${player.userId}/rg`);
    expect(section.status).toBe(200);
    expect(
      ((await readJson(section)) as { coolingOff: { expiresAt: string } }).coolingOff.expiresAt,
    ).toBe(expiresAt);
    expect((await signIn(player.email)).status).toBe(403);

    const expiredAt = new Date(Date.now() - 60_000);
    const db = e2e.app.container.get(DRIZZLE).db;
    await db
      .update(rgExclusion)
      .set({ expiresAt: expiredAt, startsAt: new Date(Date.now() - 3_600_000) })
      .where(eq(rgExclusion.userId, player.userId));
    await db.update(user).set({ rgBlockedUntil: expiredAt }).where(eq(user.id, player.userId));
    await vi.waitFor(
      async () => {
        expect((await signIn(player.email)).status).toBe(200);
      },
      { timeout: 10_000, interval: 200 },
    );
  });
});
