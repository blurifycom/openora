import type { Uuid } from '@openora/core/contracts';
import type { DrizzleDb } from '@openora/core/server';
import type { WalletCommandsDeps } from '../commands/deps.js';

export async function auditSubject(
  deps: WalletCommandsDeps,
  txn: DrizzleDb,
  { userId, resourceType, resourceId }: { userId: Uuid; resourceType: string; resourceId: Uuid },
): Promise<{ resourceType: string; resourceId: string }> {
  const playerId = await deps.ports.identityReader?.getPlayerIdByUserId(userId, txn);
  return playerId ? { resourceType: 'player', resourceId: playerId } : { resourceType, resourceId };
}
