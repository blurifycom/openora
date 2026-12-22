import { describe, expect, it } from 'vitest';
import { implement, ORPCError } from '@orpc/server';
import { oc } from '@orpc/contract';
import type { AccountReader } from '@openora/core/contracts';
import { makeAuditWriter, mock } from '../../../testing/doubles.js';
import { AdminGuard } from '../../auth/admin-guard.js';
import type { DrizzleService } from '../../db/index.js';
import { noteGrantedPermission, withRequestContext } from '../../kernel/request-context.js';
import { adminMutationAudit } from '../admin-mutation-audit.js';

const change = implement(oc.route({ method: 'POST', path: '/change' })).handler(() => undefined);

const guard = new AdminGuard(
  {} as DrizzleService,
  undefined,
  undefined,
  undefined,
  undefined,
  undefined,
  mock<AccountReader>({ getAccounts: async () => new Map() }),
);

const failAfterGrant = async (next: () => Promise<unknown>) => {
  const audit = makeAuditWriter();
  await withRequestContext({ traceId: 'trace' }, async () => {
    noteGrantedPermission({
      userId: 'staff',
      resource: 'player',
      action: 'update',
      ip: null,
      userAgent: null,
    });
    await expect(
      adminMutationAudit(audit)({ procedure: change, path: ['change'], input: {}, next }),
    ).rejects.toBeInstanceOf(ORPCError);
  });
  return audit;
};

describe('adminMutationAudit denials after a grant', () => {
  it.each([
    ['UNAUTHORIZED', {}],
    ['FORBIDDEN', { request: { headers: {} }, auth: { userId: 'staff' } }],
  ])('writes nothing when the guard itself raises %s', async (_code, context) => {
    const audit = await failAfterGrant(() => guard.assert(context));

    expect(audit.record).not.toHaveBeenCalled();
  });

  it('records a refusal that copies the guard error without coming from the guard', async () => {
    const refusal: unknown = await guard.assert({}).catch((error: unknown) => error);
    if (!(refusal instanceof ORPCError)) {
      throw new Error('the guard did not refuse');
    }

    const audit = await failAfterGrant(() =>
      Promise.reject(new ORPCError(refusal.code, { message: refusal.message, data: refusal.data })),
    );

    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        result: 'failure',
        after: expect.objectContaining({ errorCode: 'UNAUTHORIZED' }),
      }),
    );
  });
});
