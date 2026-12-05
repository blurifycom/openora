import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as z from 'zod';
import { DRIZZLE } from '@openora/core/server';
import { adminRoleAssignment } from '@openora/core/iam/schema';
import {
  AdminTurnoverEntriesPageSchema,
  ClearTurnoverResultSchema,
} from '@openora/core/wallet/contract';
import { user } from '@openora/core/pam/schema/identity';
import { eq } from 'drizzle-orm';
import { flushAudit, newPlayer, type TestClient } from '../index.js';
import {
  bootWalletE2e,
  closeWalletE2e,
  newFundedPlayer,
  postWithdrawal,
  readTurnover,
  turnoverPlugin,
  type WalletE2e,
} from './support/wallet.js';

type Grant = { resource: string; level: 'no_access' | 'read' | 'read_write' };

const AuditPageSchema = z.object({
  items: z.array(z.object({ actorId: z.string().nullable() }).passthrough()),
});

let e2e: WalletE2e;

beforeAll(async () => {
  e2e = await bootWalletE2e([turnoverPlugin]);
});

afterAll(async () => {
  await closeWalletE2e(e2e);
});

const clearPath = (userId: string) => `/wallet/admin/players/${userId}/turnover/clear`;
const summaryPath = (userId: string) => `/wallet/admin/players/${userId}/turnover`;

async function staffWith(grants: Grant[]) {
  const created = await e2e.admin.post('/iam/roles', {
    name: `turnover role ${randomUUID().slice(0, 12)}`,
  });
  expect(created.status).toBe(200);
  const { id: roleId } = z.object({ id: z.string() }).parse(await created.json());
  const set = await e2e.admin.put(`/iam/roles/${roleId}/permissions`, { roleId, grants });
  expect(set.status).toBe(200);
  const staff = await newPlayer(e2e.app, 'turnover-staff');
  const db = e2e.app.container.get(DRIZZLE).db;
  await db.update(user).set({ role: 'admin' }).where(eq(user.id, staff.userId));
  await db.insert(adminRoleAssignment).values({ userId: staff.userId, roleId });
  return staff;
}

async function clearAudit(userId: string) {
  await flushAudit(e2e.app);
  const res = await e2e.admin.get('/audit/logs?action=wallet.turnover.cleared&page=1&limit=50');
  expect(res.status).toBe(200);
  return AuditPageSchema.parse(await res.json()).items.filter((item) =>
    JSON.stringify(item).includes(userId),
  );
}

async function adminEntries(client: TestClient, userId: string) {
  const res = await client.get(`/wallet/admin/players/${userId}/turnover/entries?limit=100`);
  expect(res.status).toBe(200);
  return AdminTurnoverEntriesPageSchema.parse(await res.json()).items;
}

describe('staff clear a deposit turnover requirement', () => {
  it('clears it once with a reason the entry and the audit log keep', async () => {
    const player = await newFundedPlayer(e2e, '100');
    const staff = await staffWith([{ resource: 'turnover', level: 'read_write' }]);
    expect((await readTurnover(player.client)).locked).toBe(true);

    const tooShort = await staff.client.post(clearPath(player.userId), { reason: 'ab' });
    expect(tooShort.status).toBe(400);
    const blank = await staff.client.post(clearPath(player.userId), { reason: '    ' });
    expect(blank.status).toBe(400);
    expect((await readTurnover(player.client)).locked).toBe(true);

    const reason = 'source of funds reviewed by compliance';
    const sent = await Promise.all([
      staff.client.post(clearPath(player.userId), { reason }),
      staff.client.post(clearPath(player.userId), { reason }),
    ]);
    for (const res of sent) {
      expect(res.status).toBe(200);
    }
    const results = await Promise.all(
      sent.map(async (res) => ClearTurnoverResultSchema.parse(await res.json())),
    );
    expect(results.filter(({ cleared }) => cleared)).toHaveLength(1);

    const summary = await readTurnover(player.client);
    expect(summary.locked).toBe(false);
    expect(Number(summary.required)).toBe(0);
    const withdrawn = await postWithdrawal(player.client, player);
    expect(withdrawn.status).toBe(200);
    const playerView = await player.client.get('/wallet/turnover/entries?limit=10');
    expect(playerView.status).toBe(200);
    expect(await playerView.text()).not.toContain(reason);

    const [entry] = await adminEntries(staff.client, player.userId);
    expect(entry).toMatchObject({
      status: 'cleared',
      clearedBy: staff.userId,
      clearReason: reason,
    });
    const audit = await clearAudit(player.userId);
    expect(audit).toHaveLength(1);
    expect(audit[0]?.actorId).toBe(staff.userId);
    expect(JSON.stringify(audit[0])).toContain(reason);
  });

  it('refuses a player, read-only staff, staff without access and an anonymous caller', async () => {
    const player = await newFundedPlayer(e2e, '100');
    const readOnly = await staffWith([{ resource: 'turnover', level: 'read' }]);
    const noAccess = await staffWith([{ resource: 'turnover', level: 'no_access' }]);
    const noGrants = await staffWith([]);
    const body = { reason: 'not allowed to do this' };

    for (const [who, client] of [
      ['a player', player.client],
      ['read-only staff', readOnly.client],
      ['staff with no access', noAccess.client],
      ['staff with no grants', noGrants.client],
    ] as const) {
      const res = await client.post(clearPath(player.userId), body);
      expect(res.status, who).toBe(403);
    }
    const anonymous = await e2e.app.app.request(clearPath(player.userId), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(anonymous.status).toBe(401);

    expect((await readOnly.client.get(summaryPath(player.userId))).status).toBe(200);
    expect((await noAccess.client.get(summaryPath(player.userId))).status).toBe(403);
    expect((await noGrants.client.get(summaryPath(player.userId))).status).toBe(403);
    expect((await player.client.get(summaryPath(player.userId))).status).toBe(403);

    expect((await readTurnover(player.client)).locked).toBe(true);
    expect(await clearAudit(player.userId)).toEqual([]);
  });
});
