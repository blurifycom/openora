import type { SportsbookFinding } from '../../contract/index.js';
import type { SportsbookFindingRow } from '../../schema/index.js';

export function toFinding(
  row: SportsbookFindingRow,
  currency: SportsbookFinding['currency'],
): SportsbookFinding {
  return {
    id: row.id,
    kind: row.kind,
    provider: row.provider,
    betId: row.betId,
    userId: row.userId,
    currency,
    detail: row.detail,
    status: row.status,
    resolvedBy: row.resolvedBy,
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    resolutionNote: row.resolutionNote,
    createdAt: row.createdAt.toISOString(),
  };
}
