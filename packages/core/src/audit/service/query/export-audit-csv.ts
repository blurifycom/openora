import type { AuditExportFilters } from '../../contract/index.js';
import type { AuditDeps } from '../shared/deps.js';
import { chainPage } from './chain-page.js';

const EXPORT_MAX_ROWS = 50_000;

export async function exportAuditCsv(deps: AuditDeps, filters: AuditExportFilters) {
  const rows = await chainPage(deps.auditDrizzle.db, filters, {
    offset: 0,
    limit: EXPORT_MAX_ROWS,
  });

  const header =
    'id,actorId,actorType,action,resourceType,resourceId,ip,correlationId,result,seq,prevHash,hash,createdAt';
  const lines = rows.map((r) =>
    [
      r.id,
      r.actorId ?? '',
      r.actorType,
      r.action,
      r.resourceType,
      r.resourceId ?? '',
      r.ip ?? '',
      r.correlationId ?? '',
      r.result ?? '',
      r.seq,
      r.prevHash ?? '',
      r.hash,
      r.createdAt.toISOString(),
    ]
      .map((v) => `"${String(v).replace(/"/g, '""')}"`)
      .join(','),
  );

  return [header, ...lines].join('\n');
}
