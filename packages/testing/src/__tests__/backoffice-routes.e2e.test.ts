import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { DRIZZLE, loadExtensions } from '@openora/core/server';
import { user } from '@openora/core/pam/schema/identity';
import { game, gameProvider } from '@openora/core/casino/schema/gaming';
import { adminRole, adminRoleAssignment, adminRolePermission } from '@openora/core/iam/schema';
import {
  asAdmin,
  asPlayer,
  bootE2e,
  closeE2e,
  newPlayer,
  readJson,
  registerEligiblePlayer,
  type E2e,
  type TestClient,
} from '../index.js';

let e2e: E2e;
let admin: TestClient;
let outsider: TestClient;
let playerUserId: string;
let transactionId: string;
let gameId: string;

const db = () => e2e.app.container.get(DRIZZLE).db;

async function staffWithoutAccess() {
  const roleId = randomUUID();
  await db()
    .insert(adminRole)
    .values({ id: roleId, name: `content only ${roleId}`, isSuperAdmin: false });
  await db().insert(adminRolePermission).values({ roleId, resource: 'content', level: 'read' });
  const staff = await newPlayer(e2e.app, 'backoffice-outsider');
  await db().update(user).set({ role: 'admin' }).where(eq(user.id, staff.userId));
  await db().insert(adminRoleAssignment).values({ userId: staff.userId, roleId });
  return asPlayer(e2e.app.app, { email: staff.email });
}

async function seedGame() {
  const marker = randomUUID();
  const [provider] = await db()
    .insert(gameProvider)
    .values({ slug: `bo-${marker}`, name: 'Backoffice Provider', isActive: true })
    .returning();
  const [created] = await db()
    .insert(game)
    .values({
      name: 'Backoffice Game',
      slug: `bo-game-${marker}`,
      providerId: provider!.id,
      aggregator: 'direct',
      isActive: false,
    })
    .returning();
  return created!.id;
}

async function ok(response: Promise<Response>) {
  const res = await response;
  expect(res.status, await res.clone().text()).toBe(200);
  return readJson(res);
}

beforeAll(async () => {
  e2e = await bootE2e({ plugins: await loadExtensions() });
  admin = await asAdmin(e2e.app.app);
  outsider = await staffWithoutAccess();
  gameId = await seedGame();

  const player = await registerEligiblePlayer(e2e, 'backoffice-player');
  const deposit = await player.client.post('/wallet/deposit', {
    amount: '25',
    currency: 'USD',
    idempotencyKey: randomUUID(),
  });
  expect(deposit.status, await deposit.clone().text()).toBe(200);
  playerUserId = player.userId;
  const listed = await ok(admin.get(`/backoffice/transactions?userId=${playerUserId}`));
  transactionId = listed.items[0].id;
});

afterAll(async () => {
  await closeE2e(e2e);
});

describe('backoffice reads', () => {
  it('returns platform stats', async () => {
    const stats = await ok(admin.get('/backoffice/stats'));

    expect(stats.totalUsers).toBeGreaterThan(0);
  });

  it('returns one user', async () => {
    expect((await ok(admin.get(`/backoffice/users/${playerUserId}`))).id).toBe(playerUserId);
  });

  it('lists and returns a transaction', async () => {
    const listed = await ok(admin.get(`/backoffice/transactions?userId=${playerUserId}`));
    const detail = await ok(admin.get(`/backoffice/transactions/${transactionId}`));

    expect(listed.total).toBe(1);
    expect(detail.id).toBe(transactionId);
  });

  it('returns game performance, one game trend and player activity', async () => {
    expect(await ok(admin.get('/backoffice/analytics/games'))).toBeInstanceOf(Array);
    expect(
      (await ok(admin.get(`/backoffice/analytics/games/${gameId}/trend`))).totals,
    ).toBeDefined();
    expect((await ok(admin.get('/backoffice/analytics/players'))).retention).toBeDefined();
  });

  it('refuses staff without the matching permission', async () => {
    const paths = [
      '/backoffice/stats',
      `/backoffice/users/${playerUserId}`,
      '/backoffice/transactions',
      `/backoffice/transactions/${transactionId}`,
      '/backoffice/analytics/games',
      `/backoffice/analytics/games/${gameId}/trend`,
      '/backoffice/analytics/players',
    ];

    for (const path of paths) {
      expect((await outsider.get(path)).status, path).toBe(403);
    }
  });
});

describe('backoffice user update', () => {
  it('deactivates a player', async () => {
    const target = await newPlayer(e2e.app, 'backoffice-update');

    const res = await admin.patch(`/backoffice/users/${target.userId}`, { isActive: false });

    expect(res.status, await res.clone().text()).toBe(200);
    expect((await readJson(res)).isActive).toBe(false);
  });

  it('refuses staff without player update rights and leaves the user unchanged', async () => {
    const target = await newPlayer(e2e.app, 'backoffice-refused');

    const res = await outsider.patch(`/backoffice/users/${target.userId}`, { isActive: false });

    expect(res.status).toBe(403);
    expect((await ok(admin.get(`/backoffice/users/${target.userId}`))).isActive).toBe(true);
  });
});
