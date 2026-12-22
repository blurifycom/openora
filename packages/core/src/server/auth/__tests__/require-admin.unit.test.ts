import { oc } from '@orpc/contract';
import { call } from '@orpc/server';
import * as z from 'zod';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import {
  UuidSchema,
  type Account,
  type AccountReader,
  type AdminGrant,
} from '@openora/core/contracts';
import type { DrizzleService } from '../../db/index.js';
import {
  implementContract,
  withRequestContext,
  type EventBus,
  type OssContext,
  type RequestContext,
} from '../../kernel/index.js';
import { createAdminGuard, type AdminCaller } from '../admin-guard.js';
import { requireAdmin } from '../require-admin.js';

const ADMIN_ID = '00000000-0000-4000-8000-0000000000aa';
const PLAYER_ID = '00000000-0000-4000-8000-0000000000bb';

const account = (userId: string, role: string): Account => ({
  userId,
  username: role,
  name: role,
  avatarUrl: null,
  role,
  isActive: true,
  excluded: false,
  player: null,
});

const accounts = new Map([
  [ADMIN_ID, account(ADMIN_ID, 'admin')],
  [PLAYER_ID, account(PLAYER_ID, 'player')],
]);

const accountReader: AccountReader = {
  getAccounts: async (userIds) =>
    new Map([...accounts].filter(([userId]) => userIds.includes(userId))),
  findPlayerByUsername: async () => null,
  searchPlayers: async () => [],
  findUserIdByPlayerId: async () => null,
};

const contract = {
  remove: oc.input(z.object({ id: UuidSchema })).output(z.object({ by: z.string() })),
};

function setup(grants: AdminGrant[]) {
  const emit = vi.fn();
  const handled = vi.fn();
  const guard = createAdminGuard({
    drizzle: {} as DrizzleService,
    sessions: undefined,
    permissionResolver: { getGrants: async () => grants, isSuperAdmin: async () => false },
    events: { emit } as Partial<EventBus> as EventBus,
    accounts: accountReader,
  });
  const os = implementContract(contract);
  const router = os.router({
    remove: os.remove
      .use(requireAdmin(guard, 'player-note', 'delete'))
      .handler(({ context: { admin, request } }) => {
        expectTypeOf(admin).toEqualTypeOf<AdminCaller>();
        expectTypeOf(request).toEqualTypeOf<OssContext['request']>();
        handled();
        return { by: admin.userId };
      }),
  });
  const requestContext: RequestContext = { traceId: 'trace' };
  const remove = (userId: string | undefined, id = ADMIN_ID) =>
    withRequestContext(requestContext, () =>
      call(
        router.remove,
        { id },
        {
          context: {
            request: { headers: { 'user-agent': 'test' } },
            clientMeta: { ip: null, userAgent: null },
            ...(userId && { auth: { userId } }),
          },
        },
      ),
    );
  return { emit, guard, handled, remove, requestContext };
}

const DELETE_GRANT = [{ resource: 'player-note', action: 'delete' }];

describe('requireAdmin', () => {
  it('puts the caller in the context and notes the grant for the audit trail', async () => {
    const { emit, handled, remove, requestContext } = setup(DELETE_GRANT);

    await expect(remove(ADMIN_ID)).resolves.toEqual({ by: ADMIN_ID });

    expect(handled).toHaveBeenCalledOnce();
    expect(emit).not.toHaveBeenCalled();
    expect(requestContext.audit?.grant).toMatchObject({
      userId: ADMIN_ID,
      resource: 'player-note',
      action: 'delete',
      userAgent: 'test',
    });
  });

  it.each([
    ['an admin without the permission', ADMIN_ID, 'permission_denied'],
    ['a player', PLAYER_ID, 'admin_required'],
  ])('refuses %s before the handler and reports the denial', async (_name, userId, reason) => {
    const { emit, handled, remove, requestContext } = setup([]);

    await expect(remove(userId)).rejects.toMatchObject({ code: 'FORBIDDEN', data: { reason } });

    expect(handled).not.toHaveBeenCalled();
    expect(requestContext.audit?.grant).toBeUndefined();
    await vi.waitFor(() =>
      expect(emit).toHaveBeenCalledWith(
        'identity.user.unauthorized_access',
        expect.objectContaining({ userId, resource: 'player-note', action: 'delete' }),
      ),
    );
  });

  it('refuses a request without a session', async () => {
    const { handled, remove } = setup(DELETE_GRANT);

    await expect(remove(undefined)).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      data: { reason: 'authentication_required' },
    });
    expect(handled).not.toHaveBeenCalled();
  });

  it('validates the input first, as a guard called inside the handler does', async () => {
    const { emit, guard, remove } = setup([]);
    const assert = vi.spyOn(guard, 'assert');

    await expect(remove(PLAYER_ID, 'not-a-uuid')).rejects.toMatchObject({ code: 'BAD_REQUEST' });

    expect(assert).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  it('accepts only an action of the resource', () => {
    const { guard } = setup([]);
    // @ts-expect-error
    requireAdmin(guard, 'player-note', 'approve');
  });
});
