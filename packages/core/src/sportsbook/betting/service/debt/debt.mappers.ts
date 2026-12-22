import type { SportsbookDebt } from '../../contract/index.js';
import type { SportsbookPlayerDebtRow } from '../../schema/index.js';

export function toDebt(row: SportsbookPlayerDebtRow, holdActive: boolean): SportsbookDebt {
  return {
    id: row.id,
    userId: row.userId,
    currency: row.currency,
    owed: row.owed,
    collected: row.collected,
    writtenOff: row.writtenOff,
    outstanding: row.outstanding,
    status: row.status,
    holdActive,
    writtenOffBy: row.writtenOffBy,
    writtenOffReason: row.writtenOffReason,
    writtenOffAt: row.writtenOffAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function debtSnapshot(row: SportsbookPlayerDebtRow | undefined) {
  return row
    ? {
        currency: row.currency,
        owed: row.owed,
        collected: row.collected,
        writtenOff: row.writtenOff,
        outstanding: row.outstanding,
        status: row.status,
      }
    : null;
}
