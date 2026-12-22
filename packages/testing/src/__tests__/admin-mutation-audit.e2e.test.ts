import { ORPCError } from '@orpc/server';
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { USER_COMMANDS } from '@openora/core/contracts';
import { DRIZZLE } from '@openora/core/server';
import { auditLog } from '@openora/core/audit/schema';
import {
  asAdmin,
  asPlayer,
  bootE2e,
  closeE2e,
  flushAudit,
  newPlayer,
  newStaff,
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
