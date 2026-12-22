import { randomUUID } from 'node:crypto';
import { ORPCError } from '@orpc/server';
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AUDIT_WRITER, USER_COMMANDS, type AuditWritePort } from '@openora/core/contracts';
import { DRIZZLE } from '@openora/core/server';
import { auditLog } from '@openora/core/audit/schema';
import { user } from '@openora/core/pam/schema/identity';
import { player } from '@openora/core/pam/schema/profile';
import {
  asAdmin,
  asPlayer,
  bootE2e,
  closeE2e,
  flushAudit,
  newPlayer,
  newStaff,
  readJson,
  uniqueUsername,
  type E2e,
  type TestClient,
} from '../index.js';

let e2e: E2e;
let admin: TestClient;

const db = () => e2e.app.container.get(DRIZZLE).db;

beforeAll(async () => {
  e2e = await bootE2e();
  admin = await asAdmin(e2e.app.app);
}, 120_000);

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(() => closeE2e(e2e));

const auditRows = async (resourceId: string, action: string) => {
  await flushAudit(e2e.app);
  return db()
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.resourceId, resourceId), eq(auditLog.action, action)));
};

const userRow = async (userId: string) => {
  const [row] = await db()
    .select({ username: user.username, isActive: user.isActive })
    .from(user)
    .where(eq(user.id, userId));
  return row;
};

const playerStatus = async (playerId: string) => {
  const [row] = await db()
    .select({ status: player.status })
    .from(player)
    .where(eq(player.id, playerId));
  return row?.status;
};

const failAuditWritesOf = (action: string) => {
  const writer = e2e.app.container.get(AUDIT_WRITER);
  const refuse = (entry: Parameters<AuditWritePort['record']>[0]) => {
    if (entry.action === action) {
      throw new Error('audit store is down');
    }
  };
  const record = writer.record.bind(writer);
  const recordInTransaction = writer.recordInTransaction.bind(writer);
  vi.spyOn(writer, 'record').mockImplementation(async (entry) => {
    refuse(entry);
    return record(entry);
  });
  vi.spyOn(writer, 'recordInTransaction').mockImplementation(async (tx, entry) => {
    refuse(entry);
    return recordInTransaction(tx, entry);
  });
};

describe('the failure record of an admin mutation', () => {
  it.each(['FORBIDDEN', 'UNAUTHORIZED'] as const)(
    'is written when a port refuses with %s after the guard let the caller in',
    async (code) => {
      const { playerId } = await newPlayer(e2e.app, 'port-denial');
      const commands = e2e.app.container.get(USER_COMMANDS);
      vi.spyOn(commands, 'setUsername').mockRejectedValue(new ORPCError(code));

      const res = await admin.patch(`/players/${playerId}`, { username: uniqueUsername('port') });

      expect(res.status).toBe(code === 'FORBIDDEN' ? 403 : 401);
      expect(await auditRows(playerId, 'admin.player.update')).toEqual([
        expect.objectContaining({
          result: 'failure',
          after: expect.objectContaining({ errorCode: code }),
        }),
      ]);
    },
  );

  it('is not written when the guard itself refuses a later check', async () => {
    const staff = await newStaff(e2e.app, 'guard-denial', 'admin');
    const target = await newStaff(e2e.app, 'guard-denial-target', 'admin');
    const client = await asPlayer(e2e.app.app, { email: staff.email });

    const res = await client.patch(`/backoffice/users/${target.userId}`, { isActive: false });

    expect(res.status).toBe(403);
    expect(await auditRows(target.userId, 'admin.player.update')).toEqual([]);
  });
});

describe('an admin change whose audit record cannot be written', () => {
  it('keeps the account active', async () => {
    const { userId } = await newPlayer(e2e.app, 'rollback-user');
    failAuditWritesOf('admin.user.updated');

    const res = await admin.patch(`/backoffice/users/${userId}`, { isActive: false });

    expect(res.status).toBe(500);
    expect((await userRow(userId))?.isActive).toBe(true);
  });

  it('keeps the player as it was', async () => {
    const { userId, playerId } = await newPlayer(e2e.app, 'rollback-update');
    const before = await userRow(userId);
    failAuditWritesOf('admin.player.updated');

    const res = await admin.patch(`/players/${playerId}`, {
      username: uniqueUsername('rolled'),
      status: 'suspended',
    });

    expect(res.status).toBe(500);
    expect(await userRow(userId)).toEqual(before);
    expect(await playerStatus(playerId)).toBe('active');
  });

  it('keeps the player open', async () => {
    const { playerId } = await newPlayer(e2e.app, 'rollback-remove');
    failAuditWritesOf('admin.player.removed');

    const res = await admin.del(`/players/${playerId}`);

    expect(res.status).toBe(500);
    expect(await playerStatus(playerId)).toBe('active');
  });
});

describe('the record of an admin change', () => {
  it('holds the state before and after it, once', async () => {
    const { userId, playerId } = await newPlayer(e2e.app, 'recorded');
    const username = uniqueUsername('recorded');
    const previous = (await userRow(userId))?.username;

    await admin.patch(`/players/${playerId}`, { username, status: 'suspended' });
    await admin.patch(`/backoffice/users/${userId}`, { isActive: false });
    await admin.del(`/players/${playerId}`);

    expect(await auditRows(playerId, 'admin.player.updated')).toEqual([
      expect.objectContaining({
        before: { username: previous, status: 'active', level: expect.any(Number) },
        after: { username, status: 'suspended', level: expect.any(Number) },
      }),
    ]);
    expect(await auditRows(userId, 'admin.user.updated')).toEqual([
      expect.objectContaining({
        before: { isActive: true, role: 'player' },
        after: { isActive: false, role: 'player' },
      }),
    ]);
    expect(await auditRows(playerId, 'admin.player.removed')).toEqual([
      expect.objectContaining({ before: { status: 'suspended' }, after: { status: 'closed' } }),
    ]);
  });

  it('holds the role through its creation, rename and removal', async () => {
    const name = `audited ${randomUUID()}`;
    const renamed = `renamed ${randomUUID()}`;
    const role = await readJson(await admin.post('/iam/roles', { name }));

    await admin.patch(`/iam/roles/${role.id}`, { name: renamed });
    await admin.del(`/iam/roles/${role.id}`);

    await vi.waitFor(async () => {
      const recorded = await Promise.all(
        ['created', 'updated', 'deleted'].map((change) => auditRows(role.id, `iam.role.${change}`)),
      );
      expect(recorded.flat().map(({ before, after }) => ({ before, after }))).toEqual([
        { before: null, after: { name } },
        { before: { name }, after: { name: renamed } },
        { before: { name: renamed }, after: null },
      ]);
    });
  });
});
