import type { SportsbookBetRow, SportsbookBetTransactionRow } from '../../schema/index.js';

export function betEvent({
  bet,
  providerTxId,
  playerId,
}: {
  bet: SportsbookBetRow;
  providerTxId: SportsbookBetTransactionRow['providerTxId'];
  playerId: string | null;
}) {
  return {
    auditRecorded: true as const,
    betId: bet.id,
    userId: bet.userId,
    playerId,
    provider: bet.provider,
    providerBetId: bet.providerBetId,
    providerTxId,
    currency: bet.currency,
    version: bet.version,
  };
}
