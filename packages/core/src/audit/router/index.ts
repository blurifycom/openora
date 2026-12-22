import { implement } from '@orpc/server';
import { AdminGuard, getUserId, mapErrors, type OssContext } from '@openora/core/server';
import { auditContract } from '../contract/index.js';
import type { AuditWritePort } from '@openora/core/contracts';
import { listAudit } from '../service/query/list-audit.js';
import { listMyRgHistory } from '../service/query/list-my-rg-history.js';
import { exportAuditCsv } from '../service/query/export-audit-csv.js';
import type { AuditDeps } from '../service/shared/deps.js';

export function createAuditRouter(deps: AuditDeps, writer: AuditWritePort, adminGuard: AdminGuard) {
  const os = implement(auditContract).$context<OssContext>();

  return os.router({
    list: os.list.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'audit', 'view');
      return mapErrors({}, () => listAudit(deps, input));
    }),

    listMyRgHistory: os.listMyRgHistory.handler(({ input, context }) =>
      listMyRgHistory(deps, getUserId(context), input),
    ),

    exportCsv: os.exportCsv.handler(async ({ input, context }) => {
      const caller = await adminGuard.assert(context, 'audit', 'export');
      const csv = await exportAuditCsv(deps, input);
      await writer.record({
        actorId: caller.userId,
        actorType: 'admin',
        action: 'audit.export',
        resourceType: 'audit',
        after: { filters: input },
        ...context.clientMeta,
        result: 'success',
      });
      return { csv };
    }),
  });
}
