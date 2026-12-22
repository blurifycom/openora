import type { RakebackAccrual } from '../../contract/index.js';
import type { PromoRakebackAccrual } from '../../schema/index.js';

export const toAccrual = (row: PromoRakebackAccrual): RakebackAccrual => ({
  id: row.id,
  userId: row.userId,
  currency: row.currency,
  amount: row.amount,
  stake: row.stake,
  rolledBackStake: row.rolledBackStake,
  basis: row.basis,
  rtp: row.rtp,
  ratePercent: row.ratePercent,
  boostPercent: row.boostPercent,
  streakMode: row.streakMode,
  streakPercent: row.streakPercent,
  gameId: row.gameId,
  providerGameKey: row.providerGameKey,
  providerName: row.providerName,
  externalRoundId: row.externalRoundId,
  status: row.status,
  claimId: row.claimId,
  voidedBy: row.voidedBy,
  voidReason: row.voidReason,
  createdAt: row.createdAt.toISOString(),
  settledAt: row.settledAt?.toISOString() ?? null,
});
