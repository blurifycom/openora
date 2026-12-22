import type { DomainEventPayload } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type { BetTopic, LedgerDeps, StepHook } from './bet.types.js';

export async function announceBet<K extends BetTopic>(
  deps: LedgerDeps,
  tx: DrizzleTx,
  { topic, payload }: { topic: K; payload: DomainEventPayload<K> },
  step: StepHook | undefined,
): Promise<void> {
  await deps.events.emitInTransaction(tx, topic, payload);
  if (!step) {
    await deps.audit.recordInTransaction(tx, {
      actorType: 'player',
      actorId: payload.playerId,
      action: topic,
      resourceType: 'sportsbook_bet',
      resourceId: payload.betId,
      after: payload,
    });
  }
}
