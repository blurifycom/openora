import { pageToOffset } from '@openora/core/server';
import type { AuditListFilters } from '../../contract/index.js';
import type { AuditDeps } from '../shared/deps.js';
import { chainPage, chainCount, toDto } from './chain-page.js';

export async function listAudit(deps: AuditDeps, filters: AuditListFilters) {
  const { page, limit } = filters;
  const [rows, total] = await Promise.all([
    chainPage(deps.auditDrizzle.db, filters, { offset: pageToOffset(page, limit), limit }),
    chainCount(deps.auditDrizzle.db, filters),
  ]);
  return { items: rows.map(toDto), total, page, limit };
}
