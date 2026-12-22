import type { SportsbookProviderBetStatus } from '@openora/core/contracts';
import type { AdminCaller } from '@openora/core/server';
import type { SportsbookTransactionKind } from '../../contract/index.js';
import type { SportsbookBetRow } from '../../schema/index.js';
import { fileFinding } from '../shared/file-finding.js';
import { alignmentSteps } from './alignment-steps.js';
import { applyStep } from './apply-step.js';
import { SportsbookBetChangedError, SportsbookAlignRefusedError } from './bet.errors.js';
import type { AlignDeps } from './bet.types.js';
import { findAlignedBet } from './find-aligned-bet.js';
import { recordAlignAudit } from './record-align-audit.js';

export async function applyAlignment(
  deps: AlignDeps,
  observedAt: SportsbookBetRow,
  providerStatus: SportsbookProviderBetStatus,
  actor: AdminCaller | null,
): Promise<SportsbookTransactionKind[]> {
  const bet = await findAlignedBet(deps, observedAt.id);
  if (bet.status !== observedAt.status || bet.version !== observedAt.version) {
    throw new SportsbookBetChangedError();
  }
  const { steps, mismatch } = alignmentSteps(bet, providerStatus);

  if (mismatch) {
    await deps.drizzle.db.transaction(async (tx) => {
      await fileFinding(tx, {
        kind: 'provider_mismatch',
        dedupeKey: `provider_mismatch:${bet.id}:v${bet.version}:${providerStatus.status}`,
        provider: bet.provider,
        betId: bet.id,
        userId: bet.userId,
        detail: { betStatus: bet.status, providerStatus },
      });
      if (actor) {
        await recordAlignAudit(deps, tx, {
          actor,
          before: bet,
          after: bet,
          step: null,
          providerStatus,
        });
      }
    });
  }

  const applied: SportsbookTransactionKind[] = [];
  let before = bet;
  for (const step of steps) {
    const outcome = await applyStep(deps.ledger, step, async (tx, after) => {
      await recordAlignAudit(deps, tx, { actor, before, after, step: step.kind, providerStatus });
      before = after;
    });
    if (outcome.status === 'refused') {
      throw new SportsbookAlignRefusedError(outcome.reason, applied);
    }
    if (outcome.status === 'applied') {
      applied.push(step.kind);
    }
  }
  return applied;
}
