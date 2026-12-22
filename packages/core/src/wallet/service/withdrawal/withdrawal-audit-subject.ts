import type { Player } from '@openora/core/contracts';
import type { WalletTransaction } from '../../schema/index.js';

export function withdrawalAuditSubject(
  playerId: Player['id'] | null,
  transactionId: WalletTransaction['id'],
) {
  return playerId
    ? { resourceType: 'player', resourceId: playerId }
    : { resourceType: 'withdrawal', resourceId: transactionId };
}
