import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { DRIZZLE, loadExtensions } from '@openora/core/server';
import { user } from '@openora/core/pam/schema/identity';
import { adminRole, adminRoleAssignment, adminRolePermission } from '@openora/core/iam/schema';
import {
  asAdmin,
  asPlayer,
  assignIamRoleByKey,
  bootE2e,
  closeE2e,
  deactivateUser,
  newPlayer,
  newStaff,
  readJson,
  roleIdByKey,
  type E2e,
  type TestClient,
} from '../index.js';

const ROLE_KEY = 'kyc-aml-officer';

let e2e: E2e;
let admin: TestClient;

const scope = () => `uf${randomUUID().slice(0, 8)}`;

const account = (prefix: string) => newPlayer(e2e.app, prefix);

const setTwoFactor = (userId: string, enabled: boolean | null) =>
  e2e.app.container
    .get(DRIZZLE)
    .db.update(user)
    .set({ twoFactorEnabled: enabled })
    .where(eq(user.id, userId));

const listUsers = async (query: Record<string, string | number>, client = admin) => {
  const params = new URLSearchParams(
    Object.entries(query).map(([key, value]) => [key, String(value)]),
  );
  return client.get(`/backoffice/users?${params.toString()}`);
};

const listIds = async (query: Record<string, string | number>) => {
  const res = await listUsers(query);
  expect(res.status).toBe(200);
  const body = await readJson(res);
  return {
    ids: (body.items as { id: string }[]).map((item) => item.id).sort(),
    total: body.total as number,
  };
};

beforeAll(async () => {
  e2e = await bootE2e({ plugins: await loadExtensions() });
  admin = await asAdmin(e2e.app.app);
});

afterAll(async () => {
  await closeE2e(e2e);
});

describe('backoffice user list filters', () => {
  it('filters by role id and by role key', async () => {
    const search = scope();
    const officer = await account(search);
    await account(search);
    await assignIamRoleByKey(e2e.app.container, officer.userId, ROLE_KEY);
    const roleId = await roleIdByKey(e2e.app.container, ROLE_KEY);

    expect(await listIds({ search, role: roleId })).toEqual({ ids: [officer.userId], total: 1 });
    expect(await listIds({ search, role: ROLE_KEY })).toEqual({ ids: [officer.userId], total: 1 });
  });

  it('answers an empty page for an unknown role', async () => {
    const search = scope();
    await account(search);

    for (const role of [randomUUID(), 'no-such-role']) {
      const res = await listUsers({ search, role, page: 1, limit: 10 });
      expect(res.status).toBe(200);
      expect(await readJson(res)).toEqual({ items: [], total: 0, page: 1, limit: 10 });
    }
  });

  it('filters by active and inactive status', async () => {
    const search = scope();
    const active = await account(search);
    const inactive = await account(search);
    await deactivateUser(e2e.app, inactive.userId);

    expect(await listIds({ search, status: 'active' })).toEqual({
      ids: [active.userId],
      total: 1,
    });
    expect(await listIds({ search, status: 'inactive' })).toEqual({
      ids: [inactive.userId],
      total: 1,
    });
  });

  it('filters by two-factor state, counting an unset flag as disabled', async () => {
    const search = scope();
    const enabled = await account(search);
    const disabled = await account(search);
    const unset = await account(search);
    await setTwoFactor(enabled.userId, true);
    await setTwoFactor(disabled.userId, false);
    await setTwoFactor(unset.userId, null);

    expect(await listIds({ search, twoFactorEnabled: 'true' })).toEqual({
      ids: [enabled.userId],
      total: 1,
    });
    expect(await listIds({ search, twoFactorEnabled: 'false' })).toEqual({
      ids: [disabled.userId, unset.userId].sort(),
      total: 2,
    });
  });

  it('combines role, status, two-factor and search', async () => {
    const search = scope();
    const match = await account(search);
    const inactiveOfficer = await account(search);
    const twoFactorOfficer = await account(search);
    await account(search);
    const outsider = await account(scope());
    for (const officer of [match, inactiveOfficer, twoFactorOfficer, outsider]) {
      await assignIamRoleByKey(e2e.app.container, officer.userId, ROLE_KEY);
    }
    await deactivateUser(e2e.app, inactiveOfficer.userId);
    await setTwoFactor(twoFactorOfficer.userId, true);

    expect(
      await listIds({ search, role: ROLE_KEY, status: 'active', twoFactorEnabled: 'false' }),
    ).toEqual({ ids: [match.userId], total: 1 });
  });

  it('pages a filtered list with the full match count on every page', async () => {
    const search = scope();
    const matches = [await account(search), await account(search), await account(search)];
    const inactive = await account(search);
    await deactivateUser(e2e.app, inactive.userId);

    const first = await listIds({ search, status: 'active', limit: 2, page: 1 });
    const second = await listIds({ search, status: 'active', limit: 2, page: 2 });

    expect(first.total).toBe(3);
    expect(second.total).toBe(3);
    expect(first.ids).toHaveLength(2);
    expect(second.ids).toHaveLength(1);
    expect(first.ids.filter((id) => second.ids.includes(id))).toEqual([]);
    expect([...first.ids, ...second.ids].sort()).toEqual(matches.map((m) => m.userId).sort());
  });

  it.each([
    ['an unknown status', { status: 'bogus' }],
    ['a non-boolean two-factor flag', { twoFactorEnabled: 'maybe' }],
    ['an empty role', { role: '' }],
  ])('refuses %s with 400', async (_case, query) => {
    const res = await listUsers(query);

    expect(res.status).toBe(400);
  });

  it('refuses a staff member without player view rights', async () => {
    const marketing = await newStaff(e2e.app, scope(), 'marketing-banners');

    const res = await listUsers({ status: 'active' }, marketing.client);

    expect(res.status).toBe(403);
  });
});

describe('a staff role with read-only player access', () => {
  it('sees its grants, reads the player, and is refused every write and every other resource', async () => {
    const db = e2e.app.container.get(DRIZZLE).db;
    const roleId = randomUUID();
    await db
      .insert(adminRole)
      .values({ id: roleId, name: `read-only ${roleId}`, isSuperAdmin: false });
    await db.insert(adminRolePermission).values({ roleId, resource: 'player', level: 'read' });

    const staff = await newPlayer(e2e.app, 'staff-read-only');
    await db.update(user).set({ role: 'admin' }).where(eq(user.id, staff.userId));
    await db.insert(adminRoleAssignment).values({ userId: staff.userId, roleId });
    const reader = await asPlayer(e2e.app.app, { email: staff.email });

    const target = await newPlayer(e2e.app, 'staff-read-target');
    const found = await admin.get(`/players/by-user/${target.userId}`);
    const playerId = (await readJson(found)).id;

    const permissions = await reader.get('/iam/my-permissions');
    expect(permissions.status).toBe(200);
    expect(await readJson(permissions)).toEqual({
      permissions: [{ resource: 'player', level: 'read' }],
    });
    expect((await reader.get(`/players/${playerId}`)).status).toBe(200);

    const denied = [
      {
        response: await reader.patch(`/players/${playerId}`, { status: 'suspended' }),
        resource: 'player',
        action: 'update',
      },
      {
        response: await reader.get('/audit/logs?limit=1'),
        resource: 'audit',
        action: 'view',
      },
      {
        response: await reader.get(`/wallet/transactions/${target.userId}`),
        resource: 'transaction',
        action: 'view',
      },
    ];
    for (const { response, resource, action } of denied) {
      expect(response.status).toBe(403);
      const body = await readJson(response);
      expect([body.data?.reason, body.data?.resource]).toEqual(['permission_denied', resource]);
      expect(body.data?.action).toBe(action);
    }

    const after = await readJson(await admin.get(`/players/by-user/${target.userId}`));
    expect(after.status).toBe('active');
  });
});
