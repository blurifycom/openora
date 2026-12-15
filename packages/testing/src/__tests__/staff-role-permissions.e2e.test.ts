import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DRIZZLE } from '@openora/core/server';
import { user } from '@openora/core/pam/schema/identity';
import { adminRole, adminRoleAssignment, adminRolePermission } from '@openora/core/iam/schema';
import {
  asAdmin,
  asPlayer,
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
}, 120_000);

afterAll(() => closeE2e(e2e));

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
